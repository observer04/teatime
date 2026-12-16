import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createScreenShare, isScreenShareSupported, SCREEN_VIDEO_CONSTRAINTS } from '../screenShare';

function makeTrack(kind = 'video', extra = {}) {
  return {
    kind,
    enabled: true,
    readyState: 'live',
    onended: null,
    stop: vi.fn(function stop() { this.readyState = 'ended'; }),
    getSettings: () => ({ width: 1920, height: 1080 }),
    ...extra,
  };
}

function makeSender(track) {
  const sender = { track, replaceTrack: vi.fn(async (next) => { sender.track = next; }) };
  return sender;
}

function setup({ senders, camera = makeTrack('video'), getDisplayMedia } = {}) {
  const screen = makeTrack('video');
  const stream = { id: 'screen', getTracks: () => [screen], getVideoTracks: () => [screen] };
  const gdm = getDisplayMedia || vi.fn().mockResolvedValue(stream);
  const sendersList = senders || [makeSender(camera), makeSender(camera)];
  const onChange = vi.fn();
  const diag = vi.fn();
  const controller = createScreenShare({
    getVideoSenders: () => sendersList,
    getCameraTrack: () => camera,
    onChange,
    diag,
    getDisplayMedia: gdm,
  });
  return { controller, screen, stream, camera, senders: sendersList, onChange, diag, gdm };
}

describe('createScreenShare', () => {
  beforeEach(() => vi.clearAllMocks());

  it('replaces the video track on every sender when sharing starts', async () => {
    const { controller, screen, senders, onChange, diag } = setup();
    await expect(controller.start()).resolves.toEqual({ status: 'started' });

    senders.forEach((sender) => expect(sender.replaceTrack).toHaveBeenCalledWith(screen));
    expect(controller.isActive()).toBe(true);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ active: true, track: screen }));
    expect(diag).toHaveBeenCalledWith('screen_share_start', expect.objectContaining({ width: 1920, height: 1080, senders: 2 }));
  });

  it('puts the camera back and stops the display track on stop', async () => {
    const { controller, screen, camera, senders, onChange, diag } = setup();
    await controller.start();
    await controller.stop('user');

    senders.forEach((sender) => expect(sender.replaceTrack).toHaveBeenLastCalledWith(camera));
    expect(screen.stop).toHaveBeenCalled();
    expect(controller.isActive()).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ active: false, reason: 'user' }));
    expect(diag).toHaveBeenCalledWith('screen_share_stop', { reason: 'user' });
  });

  it("restores the camera when the browser's own Stop sharing ends the track", async () => {
    const { controller, screen, camera, senders, diag } = setup();
    await controller.start();

    screen.onended();
    await vi.waitFor(() => expect(controller.isActive()).toBe(false));

    senders.forEach((sender) => expect(sender.replaceTrack).toHaveBeenLastCalledWith(camera));
    expect(diag).toHaveBeenCalledWith('screen_share_stop', { reason: 'ended' });
  });

  it('keeps the camera and reports no error when the picker is cancelled', async () => {
    const cancel = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    const { controller, senders, onChange, diag } = setup({ getDisplayMedia: vi.fn().mockRejectedValue(cancel) });

    await expect(controller.start()).resolves.toEqual({ status: 'cancelled' });

    senders.forEach((sender) => expect(sender.replaceTrack).not.toHaveBeenCalled());
    expect(controller.isActive()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(diag).toHaveBeenCalledWith('screen_share_cancelled', expect.any(Object));
    expect(diag).not.toHaveBeenCalledWith('error', expect.anything());
  });

  it('reports other capture failures as errors', async () => {
    const boom = Object.assign(new Error('no source'), { name: 'NotFoundError' });
    const { controller, diag } = setup({ getDisplayMedia: vi.fn().mockRejectedValue(boom) });

    const result = await controller.start();

    expect(result.status).toBe('error');
    expect(diag).toHaveBeenCalledWith('error', expect.objectContaining({ stage: 'getDisplayMedia', name: 'NotFoundError' }));
  });

  it('leaves a camera that was off off: the camera track is never re-enabled', async () => {
    const camera = makeTrack('video', { enabled: false });
    const { controller, senders } = setup({ camera });

    await controller.start();
    expect(camera.enabled).toBe(false);
    await controller.stop();

    expect(camera.enabled).toBe(false);
    senders.forEach((sender) => expect(sender.track).toBe(camera));
  });

  it('sends nothing on stop if the camera has since ended', async () => {
    const camera = makeTrack('video');
    const { controller, senders } = setup({ camera });
    await controller.start();
    camera.readyState = 'ended';
    await controller.stop();
    senders.forEach((sender) => expect(sender.replaceTrack).toHaveBeenLastCalledWith(null));
  });

  it('stops the capture and reports an error when there is no video sender', async () => {
    const { controller, screen, diag, onChange } = setup({ senders: [] });

    const result = await controller.start();

    expect(result.status).toBe('error');
    expect(screen.stop).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(diag).toHaveBeenCalledWith('error', expect.objectContaining({ stage: 'replaceTrack_start' }));
  });

  it('keeps sharing when only some senders reject the track', async () => {
    const camera = makeTrack('video');
    const bad = makeSender(camera);
    bad.replaceTrack.mockRejectedValue(new Error('closed'));
    const good = makeSender(camera);
    const { controller, diag } = setup({ senders: [bad, good], camera });

    await expect(controller.start()).resolves.toEqual({ status: 'started' });
    expect(diag).toHaveBeenCalledWith('error', expect.objectContaining({ stage: 'replaceTrack_start' }));
  });

  it('serializes rapid start/stop calls', async () => {
    const { controller, gdm, senders } = setup();

    const results = await Promise.all([controller.start(), controller.start(), controller.stop(), controller.start()]);

    expect(results.map((r) => r.status)).toEqual(['started', 'already', 'stopped', 'started']);
    expect(gdm).toHaveBeenCalledTimes(2);
    expect(controller.isActive()).toBe(true);
    expect(senders[0].replaceTrack).toHaveBeenCalledTimes(3);
  });

  it('runs a stop that arrives while the picker is open after the start finishes', async () => {
    let resolvePicker;
    const screen = makeTrack('video');
    const stream = { getTracks: () => [screen], getVideoTracks: () => [screen] };
    const picker = new Promise((resolve) => { resolvePicker = () => resolve(stream); });
    const { controller } = setup({ getDisplayMedia: vi.fn(() => picker) });

    const start = controller.start();
    expect(controller.isBusy()).toBe(true);
    const stop = controller.stop();
    resolvePicker();
    await Promise.all([start, stop]);

    expect(controller.isActive()).toBe(false);
    expect(controller.isBusy()).toBe(false);
    expect(screen.stop).toHaveBeenCalled();
  });

  it('dispose stops the display track immediately and announces nothing for a share that never started', async () => {
    const { controller, screen, onChange } = setup();
    await controller.start();
    onChange.mockClear();

    controller.dispose();

    expect(screen.stop).toHaveBeenCalled();
    expect(controller.isActive()).toBe(false);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ active: false, reason: 'leave' }));

    onChange.mockClear();
    controller.dispose();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('discards a capture that finishes after the call was left', async () => {
    let resolvePicker;
    const screen = makeTrack('video');
    const stream = { getTracks: () => [screen], getVideoTracks: () => [screen] };
    const picker = new Promise((resolve) => { resolvePicker = () => resolve(stream); });
    const getDisplayMedia = vi.fn(() => picker);
    const { controller, senders, onChange } = setup({ getDisplayMedia });

    const start = controller.start();
    await vi.waitFor(() => expect(getDisplayMedia).toHaveBeenCalled()); // the picker is open
    controller.dispose();
    resolvePicker();
    await start;

    expect(screen.stop).toHaveBeenCalled();
    expect(controller.isActive()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    senders.forEach((sender) => expect(sender.replaceTrack).not.toHaveBeenCalled());
  });

  it('does not open the picker for a start that was queued before the call was left', async () => {
    const { controller, gdm } = setup();
    const start = controller.start();
    controller.dispose();
    await expect(start).resolves.toEqual({ status: 'cancelled' });
    expect(gdm).not.toHaveBeenCalled();
  });
});

describe('createScreenShare capture caps', () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  afterEach(() => {
    if (originalDescriptor) Object.defineProperty(navigator, 'mediaDevices', originalDescriptor);
    else delete navigator.mediaDevices;
  });

  it('asks the browser for at most 1920x1080 at 15 fps by default and sets contentHint', async () => {
    const screen = makeTrack('video', { applyConstraints: vi.fn() });
    const stream = { id: 'screen', getTracks: () => [screen], getVideoTracks: () => [screen] };
    const getDisplayMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', { value: { getDisplayMedia }, configurable: true, writable: true });
    const camera = makeTrack('video');
    const controller = createScreenShare({
      getVideoSenders: () => [makeSender(camera)],
      getCameraTrack: () => camera,
      onChange: vi.fn(),
      diag: vi.fn(),
    });

    await expect(controller.start()).resolves.toEqual({ status: 'started' });

    expect(getDisplayMedia).toHaveBeenCalledWith({
      video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 15 } },
      audio: false,
    });
    expect(screen.contentHint).toBe('detail');
    expect(screen.applyConstraints).not.toHaveBeenCalled();
  });

  it('re-applies the caps when the browser ignored them, and tolerates applyConstraints failing', async () => {
    const big = makeTrack('video', {
      getSettings: () => ({ width: 3840, height: 2160, frameRate: 30 }),
      applyConstraints: vi.fn().mockRejectedValue(new Error('OverconstrainedError')),
    });
    const stream = { id: 'screen', getTracks: () => [big], getVideoTracks: () => [big] };
    const { controller, onChange } = setup({ getDisplayMedia: vi.fn().mockResolvedValue(stream) });

    await expect(controller.start()).resolves.toEqual({ status: 'started' });

    expect(big.applyConstraints).toHaveBeenCalledWith(SCREEN_VIDEO_CONSTRAINTS);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ active: true }));
  });

  it('caps the sender bitrate while sharing and restores it on stop', async () => {
    const camera = makeTrack('video');
    const sender = makeSender(camera);
    const params = { encodings: [{ maxBitrate: 900_000 }] };
    sender.getParameters = vi.fn(() => params);
    sender.setParameters = vi.fn(async () => {});
    const { controller } = setup({ senders: [sender], camera });

    await controller.start();
    expect(sender.setParameters).toHaveBeenLastCalledWith(expect.objectContaining({ encodings: [{ maxBitrate: 2_500_000 }] }));

    await controller.stop();
    expect(sender.setParameters).toHaveBeenCalledTimes(2);
    expect(params.encodings[0].maxBitrate).toBe(900_000);
  });

  it('still shares when setParameters is unsupported or throws', async () => {
    const camera = makeTrack('video');
    const sender = makeSender(camera);
    sender.getParameters = vi.fn(() => ({ encodings: [{}] }));
    sender.setParameters = vi.fn().mockRejectedValue(new Error('nope'));
    const { controller } = setup({ senders: [sender], camera });

    await expect(controller.start()).resolves.toEqual({ status: 'started' });
    await expect(controller.stop()).resolves.toEqual({ status: 'stopped' });
  });
});

describe('isScreenShareSupported', () => {
  const setNav = (getDisplayMedia, userAgent) => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getDisplayMedia }, configurable: true, writable: true });
    Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  };

  it('is true on a desktop browser that exposes getDisplayMedia', () => {
    setNav(vi.fn(), 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120');
    expect(isScreenShareSupported()).toBe(true);
  });

  it('is false when getDisplayMedia is missing', () => {
    setNav(undefined, 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120');
    expect(isScreenShareSupported()).toBe(false);
  });

  it.each([
    ['Android Chrome', 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36'],
    ['iOS Safari', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1'],
    ['iPad', 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari/604.1'],
  ])('is false on %s even if the API is present', (_name, ua) => {
    setNav(vi.fn(), ua);
    expect(isScreenShareSupported()).toBe(false);
  });
});
