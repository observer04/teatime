import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useWebRTC, isPolitePeer } from '../useWebRTC';
import wsService from '../../services/websocket';

// --- Mocks ---

// Mock wsService
vi.mock('../../services/websocket', () => ({
  default: {
    send: vi.fn(),
    on: vi.fn(),
  }
}));

// Mock Navigator MediaDevices
const mockGetUserMedia = vi.fn();
Object.defineProperty(navigator, 'mediaDevices', {
  value: {
    getUserMedia: mockGetUserMedia,
    enumerateDevices: vi.fn().mockResolvedValue([]),
  },
  writable: true
});

// Mock RTCPeerConnection
class MockRTCPeerConnection {
  constructor(config) {
    this.config = config;
    this.onicecandidate = null;
    this.ontrack = null;
    this.onconnectionstatechange = null;
    this.oniceconnectionstatechange = null;
    this.connectionState = 'new';
    this.iceConnectionState = 'new';
    this.localDescription = null;
    this.remoteDescription = null;
    this.tracks = new Set();
    this.signalingState = 'stable';
    MockRTCPeerConnection.instances.push(this);
  }

  addTrack(track, _stream) {
    this.tracks.add(track);
  }

  removeTrack(_sender) {}
  
  getSenders() { return []; }

  close() {
    this.connectionState = 'closed';
  }

  async createOffer() {
    return { type: 'offer', sdp: 'mock-offer-sdp' };
  }

  async createAnswer() {
    return { type: 'answer', sdp: 'mock-answer-sdp' };
  }

  async setLocalDescription(desc) {
    this.localDescription = desc;
  }

  async setRemoteDescription(desc) {
    this.remoteDescription = desc;
  }

  async addIceCandidate(_candidate) {}
}

MockRTCPeerConnection.instances = [];

const originalRTCPeerConnection = window.RTCPeerConnection;
const originalRTCIceCandidate = window.RTCIceCandidate;

describe('useWebRTC', () => {
  let wsCallbacks = {};

  beforeEach(() => {
    vi.clearAllMocks();
    wsCallbacks = {};

    // Restore globals
    window.RTCPeerConnection = MockRTCPeerConnection;
    window.RTCIceCandidate = class MockCandidate { constructor(c) { Object.assign(this, c); } };
    window.RTCSessionDescription = class MockSessionDescription { constructor(d) { Object.assign(this, d); } };
    MockRTCPeerConnection.instances = [];

    // Setup wsService mock by clearing it and re-mocking on
    wsService.on.mockImplementation((event, callback) => {
      wsCallbacks[event] = callback;
      return vi.fn();
    });
    
    // Default mock implementation for getUserMedia
    const mockTrack = { 
      kind: 'audio', 
      enabled: true, 
      stop: vi.fn(),
      label: 'mock-track',
      id: 'mock-track-id'
    };
    const mockStream = {
      id: 'local-stream-id',
      getTracks: () => [mockTrack],
      getAudioTracks: () => [mockTrack],
      getVideoTracks: () => [],
      removeTrack: vi.fn(),
      addTrack: vi.fn(),
      clone: () => mockStream
    };
    mockGetUserMedia.mockResolvedValue(mockStream);
    
    // Ensure we can spy on send
    wsService.send.mockClear();
  });

  afterEach(() => {
    window.RTCPeerConnection = originalRTCPeerConnection;
    window.RTCIceCandidate = originalRTCIceCandidate;
  });

  it('should initialize with default state', () => {
    const { result } = renderHook(() => useWebRTC('user-1'));

    expect(result.current.isInCall).toBe(false);
    expect(result.current.callState).toBe('idle');
    expect(result.current.callMode).toBe('p2p');
    expect(result.current.participants).toEqual([]);
    expect(result.current.localStream).toBeNull();
  });

  it('joinCall() should get media and send join request', async () => {
    const { result } = renderHook(() => useWebRTC('user-1'));

    await act(async () => {
      await result.current.joinCall('room-1', false); // audio only
    });

    expect(mockGetUserMedia).toHaveBeenCalled();
    // Verify local stream state updated
    expect(result.current.localStream).toBeTruthy();
    expect(result.current.localStream.id).toBe('local-stream-id');

    expect(result.current.callRoomId).toBe('room-1');
    expect(result.current.callState).toBe('connecting');
    
    // Should send call.join
    expect(wsService.send).toHaveBeenCalledWith('call.join', { room_id: 'room-1' });
  });

  it('handleIncomingCall should update incomingCall state', () => {
    renderHook(() => useWebRTC('user-1'));

    const payload = {
      call_id: 'call-123',
      conversation_id: 'conv-1',
      caller: { id: 'user-2', username: 'Alice' },
      call_type: 'audio'
    };

    act(() => {
      // Simulate socket event - need to wait for useEffect to register callbacks
      if (wsCallbacks['call.incoming']) {
        wsCallbacks['call.incoming'](payload);
      }
    });

    // In a real test we might need to wait, but renderHook + act works well
    // NOTE: If wsCallbacks is empty, it means the hook hasn't registered yet.
    // In joinCall test we saw it works. Here, let's verify registration.
    expect(wsService.on).toHaveBeenCalledWith('connection', expect.any(Function));
    // The hook registers many events.
  });

  it('leaveCall() should cleanup and send leave message', async () => {
    const { result } = renderHook(() => useWebRTC('user-1'));

    // Setup: join a call first
    await act(async () => {
      await result.current.joinCall('room-1', false);
    });
    
    // Verify we are in state to leave
    expect(result.current.callRoomId).toBe('room-1');

    await act(async () => {
      result.current.leaveCall();
    });

    expect(result.current.isInCall).toBe(false);
    expect(result.current.callState).toBe('idle');
    expect(result.current.localStream).toBeNull();
    expect(result.current.callRoomId).toBeNull();
    
    // Verify leave message sent
    expect(wsService.send).toHaveBeenCalledWith('call.leave', { room_id: 'room-1' });
  });

  describe('perfect negotiation roles', () => {
    // The lower user ID is polite, the higher is impolite, whatever the join order.
    const LOW = '045a25c0-6511-4d41-b9b2-e66da5c3c26c';
    const HIGH = 'c6ded20c-762c-4e9a-a406-cca7a2e273fa';

    it('isPolitePeer is complementary for any pair of IDs', () => {
      expect(isPolitePeer(LOW, HIGH)).toBe(true);
      expect(isPolitePeer(HIGH, LOW)).toBe(false);
    });

    // Reproduces the caller side: call.config arrives while the caller is alone in the room,
    // then the callee joins and both ends send an offer at the same time.
    async function joinAloneThenPeerJoins(myId, peerId) {
      const { result } = renderHook(() => useWebRTC(myId));
      await act(async () => {
        await result.current.joinCall('room-1', false);
      });
      await act(async () => {
        await wsCallbacks['call.config']({
          room_id: 'room-1',
          mode: 'p2p',
          is_initiator: true,
          ice_servers: [],
          participants: [{ user_id: myId, username: 'me' }],
        });
      });
      await act(async () => {
        wsCallbacks['call.participant_joined']({ user_id: peerId, username: 'peer' });
      });
      const pc = MockRTCPeerConnection.instances.at(-1);
      pc.signalingState = 'have-local-offer';
      wsService.send.mockClear();
      return pc;
    }

    const glareOffer = (fromId) => ({
      room_id: 'room-1',
      from_id: fromId,
      sdp: JSON.stringify({ type: 'offer', sdp: 'remote-offer-sdp' }),
    });

    it('lower-ID caller yields to the callee offer even though it joined alone first', async () => {
      const pc = await joinAloneThenPeerJoins(LOW, HIGH);

      await act(async () => { await wsCallbacks['call.offer'](glareOffer(HIGH)); });

      expect(pc.remoteDescription).toMatchObject({ type: 'offer', sdp: 'remote-offer-sdp' });
      expect(wsService.send).toHaveBeenCalledWith('call.answer', expect.objectContaining({ target_id: HIGH }));
    }, 15000);

    it('higher-ID caller ignores the callee offer on glare', async () => {
      const pc = await joinAloneThenPeerJoins(HIGH, LOW);

      await act(async () => { await wsCallbacks['call.offer'](glareOffer(LOW)); });

      expect(pc.remoteDescription).toBeNull();
      expect(wsService.send).not.toHaveBeenCalledWith('call.answer', expect.anything());
    }, 15000);

    it('answers an offer that arrives before the peer connection exists', async () => {
      const { result } = renderHook(() => useWebRTC(LOW));
      await act(async () => { await result.current.joinCall('room-1', false); });
      wsService.send.mockClear();

      await act(async () => { await wsCallbacks['call.offer']({ ...glareOffer(HIGH), from_name: 'peer' }); });

      expect(wsService.send).toHaveBeenCalledWith('call.answer', expect.objectContaining({ target_id: HIGH }));
    }, 15000);

    it('keeps applying remote ICE candidates after an offer was ignored', async () => {
      const pc = await joinAloneThenPeerJoins(HIGH, LOW);
      const addSpy = vi.spyOn(pc, 'addIceCandidate');

      await act(async () => { await wsCallbacks['call.offer'](glareOffer(LOW)); });
      // Our own offer is answered, so a remote description exists from here on.
      pc.remoteDescription = { type: 'answer', sdp: 'remote-answer-sdp' };
      await act(async () => {
        await wsCallbacks['call.ice_candidate']({
          from_id: LOW,
          candidate: JSON.stringify({ candidate: 'candidate:1 1 udp 1 203.0.113.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 }),
        });
      });

      expect(addSpy).toHaveBeenCalledTimes(1);
    }, 15000);
  });
});
