import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useWebRTC } from '../useWebRTC';
import wsService from '../../services/websocket';
import { resetCallDiagRateLimit } from '../../services/callDiag';

vi.mock('../../services/websocket', () => ({
  default: { send: vi.fn(), on: vi.fn() },
}));

const mockGetUserMedia = vi.fn();
const mockGetDisplayMedia = vi.fn();

function makeTrack(kind, extra = {}) {
  return { kind, enabled: true, readyState: 'live', onended: null, stop: vi.fn(), getSettings: () => ({}), ...extra };
}

class MockPC {
  constructor() {
    this.signalingState = 'stable';
    this.senders = [];
    MockPC.instances.push(this);
  }
  addTrack(track) {
    const sender = { track, replaceTrack: vi.fn(async (next) => { sender.track = next; }) };
    this.senders.push(sender);
    return sender;
  }
  getSenders() { return this.senders; }
  addEventListener() {}
  async getStats() { return new Map(); }
  close() {}
}
MockPC.instances = [];

const originalPC = window.RTCPeerConnection;
const originalNavigatorDescriptors = {};

describe('useWebRTC screen sharing', () => {
  let ws;
  let camera;
  let mic;
  let screen;

  const muteUpdates = () => wsService.send.mock.calls.filter(([type]) => type === 'call.mute_update').map(([, payload]) => payload);

  async function joinP2P(result, { cameraEnabled = true } = {}) {
    camera.enabled = cameraEnabled;
    await act(async () => { await result.current.joinCall('room-1', true); });
    await act(async () => {
      await ws['call.config']({ room_id: 'room-1', participants: [{ user_id: 'u1' }, { user_id: 'u2', username: 'Bob' }], ice_servers: [] });
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetCallDiagRateLimit();
    ws = {};
    MockPC.instances = [];
    window.RTCPeerConnection = MockPC;

    ['mediaDevices', 'userAgent'].forEach((key) => {
      originalNavigatorDescriptors[key] = Object.getOwnPropertyDescriptor(navigator, key);
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: mockGetUserMedia, getDisplayMedia: mockGetDisplayMedia },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120', configurable: true });

    wsService.on.mockImplementation((event, cb) => {
      ws[event] = cb;
      return vi.fn();
    });

    camera = makeTrack('video');
    mic = makeTrack('audio');
    screen = makeTrack('video');
    const stream = { id: 'local', getTracks: () => [mic, camera], getAudioTracks: () => [mic], getVideoTracks: () => [camera] };
    mockGetUserMedia.mockResolvedValue(stream);
    mockGetDisplayMedia.mockResolvedValue({ id: 'screen', getTracks: () => [screen], getVideoTracks: () => [screen] });
  });

  afterEach(() => {
    window.RTCPeerConnection = originalPC;
    Object.entries(originalNavigatorDescriptors).forEach(([key, descriptor]) => {
      if (descriptor) Object.defineProperty(navigator, key, descriptor);
      else delete navigator[key];
    });
  });

  it('requests a video-only capture and swaps the track on each peer without renegotiating', async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    const pc = MockPC.instances[0];
    const videoSender = pc.senders.find((s) => s.track === camera);

    await act(async () => { await result.current.toggleScreenShare(); });

    expect(mockGetDisplayMedia).toHaveBeenCalledWith({
      video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 15 } },
      audio: false,
    });
    expect(videoSender.replaceTrack).toHaveBeenCalledWith(screen);
    expect(pc.senders.find((s) => s.track === mic).replaceTrack).not.toHaveBeenCalled();
    expect(result.current.isScreenSharing).toBe(true);
    expect(result.current.screenStream.id).toBe('screen');
    expect(muteUpdates()).toContainEqual({ room_id: 'room-1', kind: 'screen', muted: false, screen_sharing: true });
    expect(wsService.send).toHaveBeenCalledWith('call.diag', expect.objectContaining({ event: 'screen_share_start' }));
  });

  it('restores the camera and announces the stop', async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    const videoSender = MockPC.instances[0].senders.find((s) => s.track === camera);

    await act(async () => { await result.current.toggleScreenShare(); });
    await act(async () => { await result.current.toggleScreenShare(); });

    expect(videoSender.replaceTrack).toHaveBeenLastCalledWith(camera);
    expect(screen.stop).toHaveBeenCalled();
    expect(result.current.isScreenSharing).toBe(false);
    expect(muteUpdates().at(-1)).toEqual({ room_id: 'room-1', kind: 'screen', muted: false, screen_sharing: false });
  });

  it("restores the camera when the browser's Stop sharing button ends the capture", async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    const videoSender = MockPC.instances[0].senders.find((s) => s.track === camera);
    await act(async () => { await result.current.toggleScreenShare(); });

    await act(async () => { screen.onended(); });

    await vi.waitFor(() => expect(result.current.isScreenSharing).toBe(false));
    expect(videoSender.replaceTrack).toHaveBeenLastCalledWith(camera);
    expect(muteUpdates().at(-1).screen_sharing).toBe(false);
  });

  it('keeps the camera and shows no error when the picker is cancelled', async () => {
    mockGetDisplayMedia.mockRejectedValue(Object.assign(new Error('dismissed'), { name: 'NotAllowedError' }));
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    const videoSender = MockPC.instances[0].senders.find((s) => s.track === camera);

    await act(async () => { await result.current.toggleScreenShare(); });

    expect(videoSender.replaceTrack).not.toHaveBeenCalled();
    expect(result.current.isScreenSharing).toBe(false);
    expect(result.current.error).toBeNull();
    expect(muteUpdates()).toEqual([]);
  });

  it('keeps the camera off when sharing starts and stops', async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result, { cameraEnabled: false });

    await act(async () => { await result.current.toggleScreenShare(); });
    await act(async () => { await result.current.toggleScreenShare(); });

    expect(camera.enabled).toBe(false);
    expect(MockPC.instances[0].senders.find((s) => s.track === camera || s.track === screen).track).toBe(camera);
  });

  it('sends the screen, not the camera, to a peer that joins mid-share and re-announces to it', async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    await act(async () => { await result.current.toggleScreenShare(); });
    const announced = muteUpdates().length;

    await act(async () => { ws['call.participant_joined']({ user_id: 'u3', username: 'Cy' }); });

    const newPc = MockPC.instances.at(-1);
    expect(newPc.senders.map((s) => s.track)).toEqual(expect.arrayContaining([mic, screen]));
    expect(newPc.senders.map((s) => s.track)).not.toContain(camera);
    expect(muteUpdates().length).toBe(announced + 1);
    expect(muteUpdates().at(-1).screen_sharing).toBe(true);
  });

  it('stops the display track when the call is left while sharing', async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    await act(async () => { await result.current.toggleScreenShare(); });

    await act(async () => { result.current.leaveCall(); });

    expect(screen.stop).toHaveBeenCalled();
    expect(result.current.isScreenSharing).toBe(false);
    // The leave message already covers the room; no mute update goes out after it.
    const types = wsService.send.mock.calls.map(([type]) => type);
    expect(types.lastIndexOf('call.mute_update')).toBeLessThan(types.indexOf('call.leave'));
  });

  it('stops the display track on unmount', async () => {
    const { result, unmount } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    await act(async () => { await result.current.toggleScreenShare(); });

    unmount();

    expect(screen.stop).toHaveBeenCalled();
  });

  it('ignores a second click while the first is still waiting on the picker', async () => {
    let resolvePicker;
    mockGetDisplayMedia.mockReturnValue(new Promise((resolve) => { resolvePicker = resolve; }));
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);

    let first;
    let second;
    await act(async () => {
      first = result.current.toggleScreenShare();
      second = result.current.toggleScreenShare();
      resolvePicker({ getTracks: () => [screen], getVideoTracks: () => [screen] });
      await Promise.all([first, second]);
    });

    expect(mockGetDisplayMedia).toHaveBeenCalledTimes(1);
    await expect(second).resolves.toEqual({ status: 'busy' });
    expect(result.current.isScreenSharing).toBe(true);
  });

  it('records a remote participant sharing and stopping through call.mute_update', async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);

    act(() => { ws['call.mute_update']({ room_id: 'room-1', user_id: 'u2', kind: 'screen', muted: false, screen_sharing: true }); });
    expect(result.current.participants.find((p) => p.user_id === 'u2').isScreenSharing).toBe(true);

    act(() => { ws['call.mute_update']({ room_id: 'room-1', user_id: 'u2', kind: 'video', muted: true, screen_sharing: false }); });
    expect(result.current.participants.find((p) => p.user_id === 'u2').isScreenSharing).toBe(true);

    act(() => { ws['call.mute_update']({ room_id: 'room-1', user_id: 'u2', kind: 'screen', muted: false, screen_sharing: false }); });
    expect(result.current.participants.find((p) => p.user_id === 'u2').isScreenSharing).toBe(false);
  });

  it('offers screen sharing only where the browser and the call allow it', async () => {
    const { result } = renderHook(() => useWebRTC('u1'));
    expect(result.current.canScreenShare).toBe(false); // no local media yet
    await joinP2P(result);
    expect(result.current.canScreenShare).toBe(true);
  });

  it('hides screen sharing on mobile browsers', async () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile', configurable: true });
    const { result } = renderHook(() => useWebRTC('u1'));
    await joinP2P(result);
    expect(result.current.canScreenShare).toBe(false);
  });
});
