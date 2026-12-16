import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import VideoCallModal from '../VideoCallModal';
import { remoteMediaState } from '../callMedia';

const makeStream = (id) => ({ id, getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] });

function renderModal(props) {
  const base = {
    isOpen: true,
    onClose: vi.fn(),
    conversationName: 'DM',
    localStream: makeStream('local'),
    remoteStreams: {},
    isMuted: false,
    isVideoOff: false,
    onToggleMute: vi.fn(),
    onToggleVideo: vi.fn(),
    onEndCall: vi.fn(),
    participants: [],
    callState: 'connected',
  };
  const ui = (overrides) => <VideoCallModal {...base} {...props} {...overrides} />;
  const utils = render(ui());
  return { ...utils, update: (overrides) => utils.rerender(ui(overrides)) };
}

describe('VideoCallModal camera toggle', () => {
  beforeEach(() => {
    // jsdom does not implement media playback.
    window.HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  });

  it('re-attaches the local stream when the camera is turned back on', () => {
    const localStream = makeStream('local');
    const { container, update } = renderModal({ localStream });
    expect(container.querySelector('video').srcObject).toBe(localStream);

    update({ isVideoOff: true });
    expect(container.querySelector('video')).toBeNull();

    update({ isVideoOff: false });
    const video = container.querySelector('video');
    expect(video).not.toBeNull();
    expect(video.srcObject).toBe(localStream);
  });

  it('survives ten rapid camera toggles and ends with the self-view attached', () => {
    const localStream = makeStream('local');
    const { container, update } = renderModal({ localStream });

    for (let i = 0; i < 10; i += 1) update({ isVideoOff: i % 2 === 0 });
    update({ isVideoOff: false });

    expect(container.querySelector('video').srcObject).toBe(localStream);
  });

  it('shows the remote camera-off state from call.mute_update and recovers the remote video', () => {
    const remote = makeStream('remote');
    const remoteStreams = { 'peer-1': { stream: remote, username: 'peer' } };
    const { container, update } = renderModal({
      remoteStreams,
      participants: [{ user_id: 'peer-1', username: 'peer' }],
    });
    // local + remote
    expect(container.querySelectorAll('video')).toHaveLength(2);

    update({ remoteStreams, participants: [{ user_id: 'peer-1', username: 'peer', isVideoOff: true }] });
    expect(container.querySelectorAll('video')).toHaveLength(1);

    update({ remoteStreams, participants: [{ user_id: 'peer-1', username: 'peer', isVideoOff: false }] });
    const videos = [...container.querySelectorAll('video')];
    expect(videos).toHaveLength(2);
    expect(videos.some((v) => v.srcObject === remote)).toBe(true);
  });
});

describe('remoteMediaState', () => {
  it('reads P2P state by peer ID and SFU state by the entry user ID', () => {
    const participants = [
      { user_id: 'a', isMuted: true },
      { user_id: 'b', isVideoOff: true },
    ];
    const stream = {};
    expect(remoteMediaState(participants, 'a', { stream })).toEqual({ isMuted: true, isVideoOff: false });
    expect(remoteMediaState(participants, 'stream-123', { stream, userId: 'b' })).toEqual({ isMuted: false, isVideoOff: true });
    expect(remoteMediaState(participants, 'x', { stream: null })).toEqual({ isMuted: false, isVideoOff: true });
  });
});
