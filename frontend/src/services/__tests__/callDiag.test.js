import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../websocket', () => ({ default: { send: vi.fn(() => true) } }));

import wsService from '../websocket';
import { attachPeerDiagnostics, candidateType, describeError, resetCallDiagRateLimit, sendCallDiag } from '../callDiag';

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
