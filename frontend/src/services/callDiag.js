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
