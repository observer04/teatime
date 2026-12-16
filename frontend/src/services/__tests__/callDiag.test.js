import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../websocket', () => ({ default: { send: vi.fn(() => true) } }));

import wsService from '../websocket';
import { attachPeerDiagnostics, attachSfuDiagnostics, summarizeSfuStats, candidateType, describeError, resetCallDiagRateLimit, sendCallDiag } from '../callDiag';

class FakePc extends EventTarget {
  signalingState = 'stable';
  iceGatheringState = 'new';
  iceConnectionState = 'new';
  connectionState = 'new';
  async getStats() {
    const reports = new Map([
      ['pair', { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l', remoteCandidateId: 'r' }],
      ['l', { type: 'local-candidate', candidateType: 'relay' }],
      ['r', { type: 'remote-candidate', candidateType: 'srflx' }],
    ]);
    return reports;
  }
}

const diagCalls = () => wsService.send.mock.calls.filter(([type]) => type === 'call.diag').map(([, payload]) => payload);

describe('callDiag', () => {
  beforeEach(() => {
    wsService.send.mockClear();
    resetCallDiagRateLimit();
  });

  it('sends a call.diag message with room, event, data and user agent', () => {
    sendCallDiag('room-1', 'ice_connection_state', { state: 'failed' });

    expect(wsService.send).toHaveBeenCalledWith('call.diag', {
      room_id: 'room-1',
      event: 'ice_connection_state',
      data: { state: 'failed' },
      ua: navigator.userAgent,
    });
  });

  it('does nothing without a room and is rate limited', () => {
    expect(sendCallDiag(null, 'x')).toBe(false);
    for (let i = 0; i < 100; i += 1) sendCallDiag('room-1', 'burst');
    expect(diagCalls().length).toBeLessThanOrEqual(30);
  });

  it('parses candidate types and describes errors compactly', () => {
    expect(candidateType('candidate:1 1 udp 1 1.2.3.4 5 typ relay raddr 0.0.0.0 rport 0')).toBe('relay');
    expect(candidateType({ candidate: 'candidate:2 1 udp 1 abc.local 5 typ host' })).toBe('host');
    expect(candidateType('garbage')).toBe('unknown');
    expect(describeError(new DOMException('bad sdp', 'InvalidStateError'))).toEqual({ name: 'InvalidStateError', message: 'bad sdp' });
  });

  it('reports state transitions, candidate counts, the selected pair and errors', async () => {
    const pc = new FakePc();
    const diag = attachPeerDiagnostics(pc, () => 'room-1', 'peer-1');

    diag.localCandidate('candidate:1 1 udp 1 1.2.3.4 5 typ host');
    diag.localCandidate('candidate:2 1 udp 1 1.2.3.4 6 typ relay');
    diag.remoteCandidate({ candidate: 'candidate:3 1 udp 1 5.6.7.8 9 typ srflx' });

    pc.signalingState = 'have-local-offer';
    pc.dispatchEvent(new Event('signalingstatechange'));
    pc.iceConnectionState = 'connected';
    pc.dispatchEvent(new Event('iceconnectionstatechange'));
    await vi.waitFor(() => expect(diagCalls().some((p) => p.event === 'selected_pair')).toBe(true));
    diag.error('addIceCandidate', new Error('boom'));

    const events = diagCalls();
    expect(events.find((p) => p.event === 'signaling_state').data).toMatchObject({ state: 'have-local-offer', peer: 'peer-1' });
    expect(events.find((p) => p.event === 'ice_connection_state').data).toMatchObject({
      state: 'connected',
      local_candidates: { host: 1, relay: 1 },
      remote_candidates: { srflx: 1 },
    });
    expect(events.find((p) => p.event === 'selected_pair').data).toMatchObject({ local: 'relay', remote: 'srflx' });
    expect(events.find((p) => p.event === 'error').data).toMatchObject({ stage: 'addIceCandidate', message: 'boom' });
  });
});

class SfuPc extends FakePc {
  async getStats() {
    return new Map([
      ['i1', { type: 'inbound-rtp', kind: 'video', trackIdentifier: 't-v', packetsReceived: 100, packetsLost: 2, framesDecoded: 50 }],
      ['i2', { type: 'inbound-rtp', kind: 'audio', trackIdentifier: 't-a', packetsReceived: 400, packetsLost: 1 }],
      ['o1', { type: 'outbound-rtp', kind: 'video', bytesSent: 5000, framesEncoded: 30 }],
      ['o2', { type: 'outbound-rtp', kind: 'audio', bytesSent: 700 }],
    ]);
  }
}

describe('attachSfuDiagnostics', () => {
  beforeEach(() => {
    wsService.send.mockClear();
    resetCallDiagRateLimit();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const setConnected = (pc, state) => {
    pc.connectionState = state;
    pc.dispatchEvent(new Event('connectionstatechange'));
  };
  const stats = () => diagCalls().filter((p) => p.event === 'sfu_stats');

  it('summarizes inbound, per-stream frames and outbound totals compactly', async () => {
    const summary = summarizeSfuStats(await new SfuPc().getStats(), (id) => (id === 't-v' ? 'bob' : undefined));
    expect(summary).toEqual({
      in_video: { pkts: 100, lost: 2 },
      in_audio: { pkts: 400, lost: 1 },
      frames_decoded: { bob: 50 },
      out: { bytes: 5700, frames: 30 },
    });
  });

  it('tags state reports with peer sfu', () => {
    const pc = new SfuPc();
    attachSfuDiagnostics(pc, () => 'room-1');
    pc.connectionState = 'connecting';
    pc.dispatchEvent(new Event('connectionstatechange'));
    expect(diagCalls().find((p) => p.event === 'connection_state').data).toMatchObject({ peer: 'sfu', state: 'connecting' });
  });

  it('reports sfu_stats every 10 s only while connected, and stops when not', async () => {
    const pc = new SfuPc();
    const diag = attachSfuDiagnostics(pc, () => 'room-1');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stats()).toHaveLength(0);

    setConnected(pc, 'connected');
    expect(diag.isTimerRunning()).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stats()).toHaveLength(2);
    expect(stats()[0].data).toMatchObject({ peer: 'sfu', state: 'connected', in_video: { pkts: 100, lost: 2 }, out: { bytes: 5700, frames: 30 } });
    expect(JSON.stringify(stats()[0]).length).toBeLessThan(1024);

    setConnected(pc, 'disconnected');
    expect(diag.isTimerRunning()).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stats()).toHaveLength(2);
  });

  it('finish sends one last sfu_stats, stops the timer and is idempotent', async () => {
    const pc = new SfuPc();
    const diag = attachSfuDiagnostics(pc, () => 'room-1');
    setConnected(pc, 'connected');
    diag.finish();
    diag.finish();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(diag.isTimerRunning()).toBe(false);
    expect(stats()).toHaveLength(1);
    expect(stats()[0].data.final).toBe(true);
    // A late connected event after finishing does not restart the timer.
    setConnected(pc, 'connected');
    expect(diag.isTimerRunning()).toBe(false);
  });

  it('reports sfu_track_added / sfu_track_removed with ids and kind, once per track', () => {
    const pc = new SfuPc();
    const diag = attachSfuDiagnostics(pc, () => 'room-1');
    const track = Object.assign(new EventTarget(), { id: 't1', kind: 'video' });
    const stream = Object.assign(new EventTarget(), { id: 's1' });

    diag.trackAdded(track, stream, 'bob');
    stream.dispatchEvent(Object.assign(new Event('removetrack'), { track }));
    track.dispatchEvent(new Event('ended'));

    const events = diagCalls().map((p) => [p.event, p.data]);
    expect(events).toEqual([
      ['sfu_track_added', { peer: 'sfu', stream: 's1', user: 'bob', track: 't1', kind: 'video' }],
      ['sfu_track_removed', { peer: 'sfu', stream: 's1', track: 't1', kind: 'video', reason: 'removed' }],
    ]);
  });

  it('rate limits track events well below the backend cap', () => {
    const pc = new SfuPc();
    const diag = attachSfuDiagnostics(pc, () => 'room-1');
    const stream = Object.assign(new EventTarget(), { id: 's1' });
    for (let i = 0; i < 60; i += 1) {
      diag.trackAdded(Object.assign(new EventTarget(), { id: `t${i}`, kind: 'audio' }), stream);
      vi.advanceTimersByTime(300); // also clears the global 10 s limiter every so often
    }
    expect(diagCalls().filter((p) => p.event === 'sfu_track_added').length).toBeLessThanOrEqual(20);
  });
});
