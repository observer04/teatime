import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useWebRTC } from '../useWebRTC';
import wsService from '../../services/websocket';
import { resetCallDiagRateLimit } from '../../services/callDiag';

vi.mock('../../services/websocket', () => ({
  default: { send: vi.fn(), on: vi.fn() },
}));

function makeTrack(kind, id) {
  return Object.assign(new EventTarget(), {
    kind, id, enabled: true, readyState: 'live', muted: false, stop: vi.fn(), getSettings: () => ({}),
  });
}

/** A MediaStream stand-in that can fire addtrack / removetrack. */
function makeRemoteStream(id, tracks) {
  const stream = new EventTarget();
  stream.id = id;
  stream.tracks = [...tracks];
  stream.getTracks = () => stream.tracks;
  stream.getAudioTracks = () => stream.tracks.filter((t) => t.kind === 'audio');
  stream.getVideoTracks = () => stream.tracks.filter((t) => t.kind === 'video');
  stream.removeTrack = (track) => {
    stream.tracks = stream.tracks.filter((t) => t !== track);
    stream.dispatchEvent(Object.assign(new Event('removetrack'), { track }));
  };
  return stream;
}

class MockPC {
  constructor() {
    this.signalingState = 'stable';
    this.senders = [];
    MockPC.instances.push(this);
  }
  addTrack(track) {
    const sender = { track, replaceTrack: vi.fn() };
    this.senders.push(sender);
    return sender;
  }
  getSenders() { return this.senders; }
  getReceivers() { return []; }
  addEventListener() {}
  async getStats() { return new Map(); }
  close() {}
}
MockPC.instances = [];

const originalPC = window.RTCPeerConnection;
const descriptors = {};

describe('useWebRTC when a participant leaves', () => {
  let ws;

  beforeEach(() => {
    vi.clearAllMocks();
    resetCallDiagRateLimit();
    ws = {};
    MockPC.instances = [];
    window.RTCPeerConnection = MockPC;
    ['mediaDevices', 'userAgent'].forEach((key) => {
      descriptors[key] = Object.getOwnPropertyDescriptor(navigator, key);
    });
    const local = {
      id: 'local',
      getTracks: () => [makeTrack('audio', 'a'), makeTrack('video', 'v')],
      getAudioTracks: () => [makeTrack('audio', 'a')],
      getVideoTracks: () => [makeTrack('video', 'v')],
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockResolvedValue(local) },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120', configurable: true });
    wsService.on.mockImplementation((event, cb) => {
      ws[event] = cb;
      return vi.fn();
    });
  });

  afterEach(() => {
    window.RTCPeerConnection = originalPC;
    Object.entries(descriptors).forEach(([key, descriptor]) => {
      if (descriptor) Object.defineProperty(navigator, key, descriptor);
      else delete navigator[key];
    });
  });

  async function join(result, mode, others) {
    await act(async () => { await result.current.joinCall('room-1', true); });
    await act(async () => {
      await ws['call.config']({
        room_id: 'room-1',
        mode,
        participants: [{ user_id: 'me', username: 'Me' }, ...others],
        ice_servers: [],
      });
    });
  }

  const bob = { user_id: 'bob', username: 'Bob' };
  const cara = { user_id: 'cara', username: 'Cara' };

  it('SFU: removes the leaver’s stream and keeps everyone else’s, and records who left', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    await join(result, 'sfu', [bob, cara]);
    const pc = MockPC.instances[0];
    const bobStream = makeRemoteStream('s-bob', [makeTrack('audio', 'bob-a'), makeTrack('video', 'bob-v')]);
    const caraStream = makeRemoteStream('s-cara', [makeTrack('audio', 'cara-a'), makeTrack('video', 'cara-v')]);
    act(() => {
      pc.ontrack({ track: bobStream.tracks[0], streams: [bobStream] });
      pc.ontrack({ track: caraStream.tracks[0], streams: [caraStream] });
    });
    act(() => {
      ws['sfu.tracks']({ tracks: [
        { id: 'bob-a', stream_id: 's-bob', user_id: 'bob', username: 'Bob' },
        { id: 'cara-a', stream_id: 's-cara', user_id: 'cara', username: 'Cara' },
      ] });
    });
    expect(Object.keys(result.current.remoteStreams).sort()).toEqual(['s-bob', 's-cara']);
    expect(result.current.remoteStreams['s-bob'].userId).toBe('bob');

    act(() => { ws['call.participant_left']({ room_id: 'room-1', user_id: 'bob', username: 'Bob', action: 'left' }); });

    expect(Object.keys(result.current.remoteStreams)).toEqual(['s-cara']);
    expect(result.current.participants.map((p) => p.user_id)).toEqual(['me', 'cara']);
    expect(result.current.lastLeft).toMatchObject({ userId: 'bob', username: 'Bob' });
  });

  it('SFU: attributes a stream when sfu.tracks arrived before the track did', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    await join(result, 'sfu', [bob]);
    const stream = makeRemoteStream('s-bob', [makeTrack('audio', 'bob-a')]);
    act(() => { ws['sfu.tracks']({ tracks: [{ id: 'bob-a', stream_id: 's-bob', user_id: 'bob', username: 'Bob' }] }); });
    act(() => { MockPC.instances[0].ontrack({ track: stream.tracks[0], streams: [stream] }); });

    expect(result.current.remoteStreams['s-bob']).toMatchObject({ userId: 'bob', username: 'Bob' });
    act(() => { ws['call.participant_left']({ user_id: 'bob' }); });
    expect(result.current.remoteStreams).toEqual({});
  });

  it('SFU: drops a stream whose tracks the server removed, without any leave event', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    await join(result, 'sfu', [bob]);
    const audio = makeTrack('audio', 'bob-a');
    const video = makeTrack('video', 'bob-v');
    const stream = makeRemoteStream('s-bob', [audio, video]);
    act(() => { MockPC.instances[0].ontrack({ track: audio, streams: [stream] }); });
    expect(result.current.remoteStreams['s-bob']).toBeTruthy();

    act(() => { stream.removeTrack(audio); });
    expect(result.current.remoteStreams['s-bob']).toBeTruthy(); // still has video
    act(() => { stream.removeTrack(video); });
    expect(result.current.remoteStreams).toEqual({});
  });

  it('drops a stream once every one of its tracks has ended', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    await join(result, 'sfu', [bob]);
    const audio = makeTrack('audio', 'bob-a');
    const video = makeTrack('video', 'bob-v');
    const stream = makeRemoteStream('s-bob', [audio, video]);
    act(() => { MockPC.instances[0].ontrack({ track: audio, streams: [stream] }); });

    act(() => { audio.readyState = 'ended'; audio.dispatchEvent(new Event('ended')); });
    expect(result.current.remoteStreams['s-bob']).toBeTruthy();
    act(() => { video.readyState = 'ended'; video.dispatchEvent(new Event('ended')); });
    expect(result.current.remoteStreams).toEqual({});
  });

  it('P2P: removes the leaver’s tile, closes their connection and ends the call with a "left" notice', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    await join(result, 'p2p', [bob]);
    vi.useFakeTimers();
    try {
      const stream = makeRemoteStream('s-bob', [makeTrack('audio', 'bob-a'), makeTrack('video', 'bob-v')]);
      act(() => { MockPC.instances[0].ontrack({ track: stream.tracks[0], streams: [stream] }); });
      expect(result.current.remoteStreams.bob.stream).toBe(stream);

      act(() => { ws['call.participant_left']({ room_id: 'room-1', user_id: 'bob', username: 'Bob' }); });
      expect(result.current.remoteStreams).toEqual({});
      expect(result.current.lastLeft).toMatchObject({ userId: 'bob', username: 'Bob' });

      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(result.current.callState).toBe('ended');
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      expect(result.current.isInCall).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
