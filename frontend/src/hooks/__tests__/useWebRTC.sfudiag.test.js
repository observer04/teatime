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

class MockPC extends EventTarget {
  constructor() {
    super();
    this.signalingState = 'stable';
    this.connectionState = 'new';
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
  getStats = vi.fn(async () => new Map([
    ['o', { type: 'outbound-rtp', kind: 'video', bytesSent: 1234, framesEncoded: 10 }],
  ]));
  close() { this.connectionState = 'closed'; }
}
MockPC.instances = [];

const originalPC = window.RTCPeerConnection;
const descriptors = {};

const diagEvents = () => wsService.send.mock.calls
  .filter(([type]) => type === 'call.diag')
  .map(([, payload]) => payload);

describe('useWebRTC SFU call.diag', () => {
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
    vi.useRealTimers();
    window.RTCPeerConnection = originalPC;
    Object.entries(descriptors).forEach(([key, descriptor]) => {
      if (descriptor) Object.defineProperty(navigator, key, descriptor);
      else delete navigator[key];
    });
  });

  async function joinSfu(result) {
    await act(async () => { await result.current.joinCall('room-1', true); });
    await act(async () => {
      await ws['call.config']({
        room_id: 'room-1',
        mode: 'sfu',
        participants: [{ user_id: 'me', username: 'Me' }, { user_id: 'bob', username: 'Bob' }],
        ice_servers: [],
      });
    });
    return MockPC.instances[0];
  }

  const connect = (pc) => act(() => {
    pc.connectionState = 'connected';
    pc.dispatchEvent(new Event('connectionstatechange'));
  });

  it('reports state, candidates and tracks for the SFU connection as peer sfu', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    const pc = await joinSfu(result);

    act(() => { pc.iceConnectionState = 'checking'; pc.dispatchEvent(new Event('iceconnectionstatechange')); });
    act(() => { pc.onicecandidate({ candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ relay', toJSON: () => ({}) } }); });
    act(() => { pc.iceConnectionState = 'connected'; pc.dispatchEvent(new Event('iceconnectionstatechange')); });
    const audio = makeTrack('audio', 'bob-a');
    const stream = makeRemoteStream('s-bob', [audio]);
    act(() => { ws['sfu.tracks']({ tracks: [{ id: 'bob-a', stream_id: 's-bob', user_id: 'bob', username: 'Bob' }] }); });
    act(() => { pc.ontrack({ track: audio, streams: [stream] }); });
    act(() => { stream.removeTrack(audio); });

    const events = diagEvents();
    expect(events.find((p) => p.event === 'ice_connection_state' && p.data.state === 'connected').data)
      .toMatchObject({ peer: 'sfu', local_candidates: { relay: 1 } });
    expect(events.find((p) => p.event === 'sfu_track_added').data)
      .toMatchObject({ peer: 'sfu', stream: 's-bob', user: 'bob', kind: 'audio' });
    expect(events.find((p) => p.event === 'sfu_track_removed').data)
      .toMatchObject({ peer: 'sfu', stream: 's-bob', kind: 'audio' });
  });

  it('sends sfu_stats every 10 s while connected', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    const pc = await joinSfu(result);
    vi.useFakeTimers(); // after joining: the join flow uses real timers
    connect(pc);

    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });

    const stats = diagEvents().filter((p) => p.event === 'sfu_stats');
    expect(stats).toHaveLength(2);
    expect(stats[0].data).toMatchObject({ peer: 'sfu', out: { bytes: 1234, frames: 10 } });
  });

  it('leaving sends a final sfu_stats and stops the stats timer', async () => {
    const { result } = renderHook(() => useWebRTC('me'));
    const pc = await joinSfu(result);
    vi.useFakeTimers(); // after joining: the join flow uses real timers
    connect(pc);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(pc.getStats).toHaveBeenCalledTimes(1);

    await act(async () => { result.current.leaveCall(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    const stats = diagEvents().filter((p) => p.event === 'sfu_stats');
    expect(stats).toHaveLength(2);
    expect(stats[1].data.final).toBe(true);
    expect(pc.getStats).toHaveBeenCalledTimes(2); // the final read; no timer reads afterwards
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unmounting stops the stats timer', async () => {
    const { result, unmount } = renderHook(() => useWebRTC('me'));
    const pc = await joinSfu(result);
    vi.useFakeTimers();
    connect(pc);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    const reads = pc.getStats.mock.calls.length;

    unmount();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(pc.getStats.mock.calls.length).toBe(reads + 1); // only the final read at unmount
  });
});
