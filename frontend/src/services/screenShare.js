import { describeError } from './callDiag';

const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile/i;

/**
 * Screen capture is a desktop feature. Mobile Chrome and iOS Safari do not expose
 * getDisplayMedia (and a few mobile browsers that do cannot actually share), so require both
 * the API and a non-mobile user agent.
 */
export function isScreenShareSupported() {
  if (typeof navigator === 'undefined') return false;
  if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') return false;
  return !MOBILE_UA.test(navigator.userAgent || '');
}

// A 4K share is too heavy to forward through the SFU and to decode on phones, so cap the capture.
export const SCREEN_MAX_WIDTH = 1920;
export const SCREEN_MAX_HEIGHT = 1080;
export const SCREEN_MAX_FPS = 15;
export const SCREEN_MAX_BITRATE = 2_500_000; // bits per second while sharing
export const SCREEN_VIDEO_CONSTRAINTS = {
  width: { max: SCREEN_MAX_WIDTH },
  height: { max: SCREEN_MAX_HEIGHT },
  frameRate: { max: SCREEN_MAX_FPS },
};

// The user dismissing the picker (or the browser denying it) rejects with one of these.
function isCancellation(err) {
  return err?.name === 'NotAllowedError' || err?.name === 'AbortError';
}

/**
 * Swaps the outgoing video track between the camera and a screen capture without
 * renegotiating. replaceTrack keeps the sender's SSRC, payload type and m-line, so a P2P peer
 * and the SFU (which forwards the received RTP as-is) keep working untouched.
 *
 * Start and stop run one at a time on an internal queue, so rapid clicks or the browser's own
 * "Stop sharing" arriving mid-start cannot interleave.
 *
 * deps:
 *   getVideoSenders() -> RTCRtpSender[]   every sender that carries our video (each P2P peer, the SFU PC)
 *   getCameraTrack()  -> MediaStreamTrack|null   the camera track to restore; its `enabled` flag is
 *                        never touched here, so a camera that was off stays off after the share
 *   onChange({ active, stream, track, reason })   called after every state change
 *   diag(event, data)                              call.diag reporter
 *   getDisplayMedia()                              defaults to navigator.mediaDevices.getDisplayMedia
 */
export function createScreenShare({ getVideoSenders, getCameraTrack, onChange, diag, getDisplayMedia }) {
  let active = false;
  let displayTrack = null;
  let displayStream = null;
  let queue = Promise.resolve();
  let generation = 0; // bumped by dispose() so a start that outlives the call discards its capture
  let pending = 0;

  const report = (event, data) => {
    try {
      diag?.(event, data);
    } catch {
      /* diagnostics must never break a call */
    }
  };

  const enqueue = (task) => {
    pending += 1;
    const run = queue.then(task, task);
    queue = run.then(
      () => { pending -= 1; },
      () => { pending -= 1; },
    );
    return run;
  };

  const replaceAll = async (track, stage) => {
    const senders = getVideoSenders() || [];
    const results = await Promise.allSettled(senders.map((sender) => sender.replaceTrack(track)));
    let failed = 0;
    results.forEach((result) => {
      if (result.status === 'rejected') {
        failed += 1;
        report('error', { stage, ...describeError(result.reason) });
      }
    });
    return { total: senders.length, failed };
  };

  // Sender -> the maxBitrate it had before the share (undefined means it was unset).
  const savedBitrates = new Map();

  // Best effort: cap the video bitrate while sharing. Never fails the share.
  const capBitrate = async () => {
    const senders = getVideoSenders() || [];
    await Promise.allSettled(senders.map(async (sender) => {
      if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') return;
      const params = sender.getParameters();
      if (!params?.encodings?.length) return;
      if (!savedBitrates.has(sender)) savedBitrates.set(sender, params.encodings[0].maxBitrate);
      params.encodings[0].maxBitrate = SCREEN_MAX_BITRATE;
      await sender.setParameters(params);
    }));
  };

  const restoreBitrate = async () => {
    const entries = Array.from(savedBitrates.entries());
    savedBitrates.clear();
    await Promise.allSettled(entries.map(async ([sender, previous]) => {
      const params = sender.getParameters();
      if (!params?.encodings?.length) return;
      if (previous === undefined) delete params.encodings[0].maxBitrate;
      else params.encodings[0].maxBitrate = previous;
      await sender.setParameters(params);
    }));
  };

  const releaseDisplay = () => {
    const track = displayTrack;
    const stream = displayStream;
    displayTrack = null;
    displayStream = null;
    if (track) {
      track.onended = null;
      try { track.stop(); } catch { /* already stopped */ }
    }
    stream?.getTracks?.().forEach((t) => {
      try { t.stop(); } catch { /* already stopped */ }
    });
  };

  const doStart = async (gen) => {
    if (gen !== generation) return { status: 'cancelled' }; // the call ended before this start ran
    if (active) return { status: 'already' };

    const capture = getDisplayMedia || (() => navigator.mediaDevices.getDisplayMedia({ video: SCREEN_VIDEO_CONSTRAINTS, audio: false }));
    let stream;
    try {
      stream = await capture();
    } catch (err) {
      if (isCancellation(err)) {
        report('screen_share_cancelled', describeError(err));
        return { status: 'cancelled' };
      }
      report('error', { stage: 'getDisplayMedia', ...describeError(err) });
      return { status: 'error', error: err };
    }

    const track = stream?.getVideoTracks?.()[0];
    const discard = () => {
      stream?.getTracks?.().forEach((t) => {
        try { t.stop(); } catch { /* already stopped */ }
      });
    };

    if (gen !== generation) {
      // The call ended while the picker was open.
      discard();
      return { status: 'cancelled' };
    }
    if (!track) {
      discard();
      report('error', { stage: 'getDisplayMedia', name: 'NoVideoTrack', message: 'capture returned no video track' });
      return { status: 'error', error: new Error('No video track') };
    }

    // Text and UI detail matter more than motion for a screen.
    try { track.contentHint = 'detail'; } catch { /* optional */ }

    // Some browsers ignore the capture constraints; ask again on the live track (best effort).
    const captured = track.getSettings?.() || {};
    if (
      captured.width > SCREEN_MAX_WIDTH
      || captured.height > SCREEN_MAX_HEIGHT
      || captured.frameRate > SCREEN_MAX_FPS + 1
    ) {
      try {
        await track.applyConstraints?.(SCREEN_VIDEO_CONSTRAINTS);
      } catch { /* the cap is best effort */ }
    }

    const { total, failed } = await replaceAll(track, 'replaceTrack_start');
    if (total === 0 || failed === total) {
      // Nobody could take the track (or no video sender exists), so there is nothing to share to.
      discard();
      if (total === 0) report('error', { stage: 'replaceTrack_start', name: 'NoVideoSender', message: 'no video sender' });
      return { status: 'error', error: new Error('Could not send the screen') };
    }

    if (gen !== generation) {
      // dispose() ran while replaceTrack was in flight.
      discard();
      await replaceAll(getCameraTrack?.() ?? null, 'replaceTrack_rollback');
      return { status: 'cancelled' };
    }

    await capBitrate();
    if (gen !== generation) {
      discard();
      await replaceAll(getCameraTrack?.() ?? null, 'replaceTrack_rollback');
      return { status: 'cancelled' };
    }

    displayTrack = track;
    displayStream = stream;
    active = true;
    // The browser's own "Stop sharing" button ends the track without going through us.
    track.onended = () => { void stop('ended'); };

    const settings = track.getSettings?.() || {};
    report('screen_share_start', { width: settings.width, height: settings.height, senders: total, failed });
    onChange?.({ active: true, stream, track, reason: 'start' });
    return { status: 'started' };
  };

  const doStop = async (reason) => {
    if (!active) return { status: 'idle' };
    active = false;
    const camera = getCameraTrack?.() ?? null;
    // A camera that has since ended (unplugged) cannot be restored; send nothing rather than a dead track.
    const restore = camera && camera.readyState !== 'ended' ? camera : null;
    await replaceAll(restore, 'replaceTrack_stop');
    await restoreBitrate();
    releaseDisplay();
    report('screen_share_stop', { reason });
    onChange?.({ active: false, stream: null, track: null, reason });
    return { status: 'stopped' };
  };

  const start = () => {
    const gen = generation;
    return enqueue(() => doStart(gen));
  };
  const stop = (reason = 'user') => enqueue(() => doStop(reason));

  /**
   * Synchronous teardown for leaving the call: stop the capture immediately. The PCs are being
   * closed, so there is no camera to restore.
   */
  const dispose = () => {
    generation += 1;
    savedBitrates.clear();
    const wasActive = active;
    active = false;
    releaseDisplay();
    if (wasActive) {
      report('screen_share_stop', { reason: 'leave' });
      onChange?.({ active: false, stream: null, track: null, reason: 'leave' });
    }
  };

  return {
    start,
    stop,
    dispose,
    isActive: () => active,
    isBusy: () => pending > 0,
    getTrack: () => displayTrack,
  };
}
