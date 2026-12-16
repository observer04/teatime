import wsService from './websocket';

// Lightweight client-side call diagnostics. Each event is sent to the backend as a
// `call.diag` WebSocket message, which logs it at INFO with the user and room, so a
// real-device call can be followed from the server logs. Never sent to other users.

const RATE_WINDOW_MS = 10_000;
const MAX_PER_WINDOW = 30;

let windowStart = 0;
let sentInWindow = 0;

function allow(now) {
  if (now - windowStart >= RATE_WINDOW_MS) {
    windowStart = now;
    sentInWindow = 0;
  }
  if (sentInWindow >= MAX_PER_WINDOW) return false;
  sentInWindow += 1;
  return true;
}

function userAgent() {
  return typeof navigator !== 'undefined' ? navigator.userAgent : '';
}

/** Send one diagnostic event. Rate-limited; never throws. */
export function sendCallDiag(roomId, event, data = {}) {
  try {
    if (!roomId || !allow(Date.now())) return false;
    return wsService.send('call.diag', { room_id: roomId, event, data, ua: userAgent() });
  } catch {
    return false;
  }
}

/** Describe an error without leaking more than a name and a short message. */
export function describeError(err) {
  return { name: err?.name || 'Error', message: String(err?.message || err).slice(0, 200) };
}

/** Candidate type (host, srflx, prflx, relay) parsed from a candidate line. */
export function candidateType(candidate) {
  const line = typeof candidate === 'string' ? candidate : candidate?.candidate;
  return /\styp\s(\w+)/.exec(line || '')?.[1] || 'unknown';
}

function bump(counts, type) {
  counts[type] = (counts[type] || 0) + 1;
}

/** Reset the rate limiter (tests). */
export function resetCallDiagRateLimit() {
  windowStart = 0;
  sentInWindow = 0;
}

/**
 * Report state transitions, candidate counts, the selected candidate pair and errors for one
 * RTCPeerConnection. `getRoomId` is read lazily so it always reflects the current call.
 */
export function attachPeerDiagnostics(pc, getRoomId, peerId) {
  const local = {};
  const remote = {};
  const report = (event, data) => sendCallDiag(getRoomId(), event, { peer: peerId, ...data });

  const summary = () => ({ local_candidates: { ...local }, remote_candidates: { ...remote } });

  const reportSelectedPair = async () => {
    try {
      const stats = await pc.getStats();
      let pair = null;
      stats.forEach((r) => {
        if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
      });
      if (pair) {
        report('selected_pair', {
          local: stats.get(pair.localCandidateId)?.candidateType,
          remote: stats.get(pair.remoteCandidateId)?.candidateType,
        });
      }
    } catch (err) {
      report('error', { stage: 'getStats', ...describeError(err) });
    }
  };

  pc.addEventListener('signalingstatechange', () => report('signaling_state', { state: pc.signalingState }));
  pc.addEventListener('icegatheringstatechange', () => {
    report('ice_gathering_state', { state: pc.iceGatheringState, ...summary() });
  });
  pc.addEventListener('iceconnectionstatechange', () => {
    const state = pc.iceConnectionState;
    const terminal = ['connected', 'completed', 'failed', 'disconnected'].includes(state);
    report('ice_connection_state', { state, ...(terminal ? summary() : {}) });
    if (state === 'connected' || state === 'completed') reportSelectedPair();
  });
  pc.addEventListener('connectionstatechange', () => report('connection_state', { state: pc.connectionState }));

  return {
    localCandidate: (candidate) => bump(local, candidateType(candidate)),
    remoteCandidate: (candidate) => bump(remote, candidateType(candidate)),
    error: (stage, err) => report('error', { stage, ...describeError(err) }),
    summary,
  };
}

const SFU_STATS_INTERVAL_MS = 10_000;
const SFU_TRACK_EVENT_WINDOW_MS = 60_000;
const SFU_TRACK_EVENTS_PER_WINDOW = 20; // well under the backend's 120 per minute per socket
const SFU_MAX_STREAMS_IN_STATS = 12; // keeps one sfu_stats message far below the backend's 4 KB cap

/**
 * Reduce an RTCStatsReport from the SFU connection to a compact summary: inbound packets received
 * and lost per kind, frames decoded per remote stream, and outbound bytes and frames encoded.
 * `streamOf(trackId)` names the remote stream (or user) a receiving track belongs to.
 */
export function summarizeSfuStats(report, streamOf = () => undefined) {
  const inbound = { video: { pkts: 0, lost: 0 }, audio: { pkts: 0, lost: 0 } };
  const frames = {};
  const out = { bytes: 0, frames: 0 };
  report.forEach((r) => {
    const kind = r.kind || r.mediaType;
    if (r.type === 'inbound-rtp' && inbound[kind]) {
      inbound[kind].pkts += r.packetsReceived || 0;
      inbound[kind].lost += Math.max(0, r.packetsLost || 0);
      if (kind === 'video' && Object.keys(frames).length < SFU_MAX_STREAMS_IN_STATS) {
        const key = String(streamOf(r.trackIdentifier) || r.trackIdentifier || r.ssrc || '?').slice(0, 12);
        frames[key] = (frames[key] || 0) + (r.framesDecoded || 0);
      }
    } else if (r.type === 'outbound-rtp' && (kind === 'video' || kind === 'audio')) {
      out.bytes += r.bytesSent || 0;
      if (kind === 'video') out.frames += r.framesEncoded || 0;
    }
  });
  return { in_video: inbound.video, in_audio: inbound.audio, frames_decoded: frames, out };
}

/**
 * call.diag reporting for the SFU (group-call) PeerConnection: the same state, candidate and
 * selected-pair reports as a P2P peer (tagged peer: 'sfu'), plus rate-limited track added/removed
 * events and a periodic `sfu_stats` while connected. Call `finish()` when leaving: it sends one last
 * `sfu_stats` and stops the timer. `getRoomId` is read lazily.
 */
export function attachSfuDiagnostics(pc, getRoomId, { intervalMs = SFU_STATS_INTERVAL_MS } = {}) {
  const base = attachPeerDiagnostics(pc, getRoomId, 'sfu');
  const send = (roomId, event, data) => sendCallDiag(roomId, event, { peer: 'sfu', ...data });
  const trackStreams = new Map(); // track id -> stream (or user) label
  const reportedRemoved = new Set();
  let trackEvents = [];
  let timer = null;
  let finished = false;
  let inFlight = false;

  const allowTrackEvent = () => {
    const now = Date.now();
    trackEvents = trackEvents.filter((t) => now - t < SFU_TRACK_EVENT_WINDOW_MS);
    if (trackEvents.length >= SFU_TRACK_EVENTS_PER_WINDOW) return false;
    trackEvents.push(now);
    return true;
  };

  const reportStats = async (roomId, extra = {}) => {
    try {
      const report = await pc.getStats();
      send(roomId, 'sfu_stats', {
        ...extra,
        state: pc.connectionState,
        ...summarizeSfuStats(report, (id) => trackStreams.get(id)),
      });
    } catch (err) {
      base.error('sfu_getStats', err);
    }
  };

  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const startTimer = () => {
    if (timer || finished) return;
    timer = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await reportStats(getRoomId());
      } finally {
        inFlight = false;
      }
    }, intervalMs);
  };

  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'connected') startTimer();
    else stopTimer();
  });

  const trackRemoved = (track, stream, reason) => {
    if (!track || reportedRemoved.has(track.id)) return;
    reportedRemoved.add(track.id);
    if (allowTrackEvent()) {
      send(getRoomId(), 'sfu_track_removed', { stream: stream?.id, track: track.id, kind: track.kind, reason });
    }
  };

  return {
    ...base,
    /** Call from ontrack. `owner` is the user ID once sfu.tracks has told us (optional). */
    trackAdded(track, stream, owner) {
      if (!track) return;
      trackStreams.set(track.id, owner || stream?.id);
      reportedRemoved.delete(track.id);
      if (allowTrackEvent()) {
        send(getRoomId(), 'sfu_track_added', { stream: stream?.id, user: owner, track: track.id, kind: track.kind });
      }
      track.addEventListener?.('ended', () => trackRemoved(track, stream, 'ended'));
      stream?.addEventListener?.('removetrack', (event) => {
        if (event.track === track) trackRemoved(track, stream, 'removed');
      });
    },
    /** Send a last sfu_stats (when connected) and stop the timer; safe to call more than once. */
    finish() {
      if (finished) return;
      finished = true;
      stopTimer();
      if (pc.connectionState === 'connected') {
        // Start the read before the caller closes the connection.
        void reportStats(getRoomId(), { final: true });
      }
    },
    isTimerRunning: () => timer !== null,
  };
}
