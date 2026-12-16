import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import VideoCallModal from '../VideoCallModal';
import { remoteMediaState } from '../callMedia';

const liveVideo = { readyState: 'live', muted: false };
const makeStream = (id, { video = true } = {}) => ({
  id,
  getTracks: () => (video ? [liveVideo] : []),
  getVideoTracks: () => (video ? [liveVideo] : []),
  getAudioTracks: () => [],
});

const tile = (container, id) => container.querySelector(`[data-tile="tile:${id}"]`);
const videoOf = (container, id) => container.querySelector(`[data-tile-video="tile:${id}"]`);
const hasPlaceholder = (container, id) => Boolean(tile(container, id)?.querySelector('[data-testid="camera-off"]'));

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
    localUserId: 'me',
  };
  const ui = (overrides) => <VideoCallModal {...base} {...props} {...overrides} />;
  const utils = render(ui());
  return { ...utils, update: (overrides) => utils.rerender(ui(overrides)) };
}


beforeEach(() => {
  // jsdom does not implement media playback.
  window.HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
});

const me = { user_id: 'me', username: 'Me' };
const peers = (...names) => names.map((n) => ({ user_id: n, username: n[0].toUpperCase() + n.slice(1) }));
const streamsFor = (...names) => Object.fromEntries(names.map((n) => [n, { stream: makeStream(`s-${n}`), username: n }]));

describe('VideoCallModal camera toggle', () => {
  it('keeps the self-view attached across camera toggles (the element is never torn down)', () => {
    const localStream = makeStream('local');
    const { container, update } = renderModal({ localStream });
    const video = videoOf(container, 'me');
    expect(video.srcObject).toBe(localStream);

    update({ isVideoOff: true });
    expect(hasPlaceholder(container, 'me')).toBe(true);
    expect(videoOf(container, 'me')).toBe(video);

    update({ isVideoOff: false });
    expect(hasPlaceholder(container, 'me')).toBe(false);
    expect(videoOf(container, 'me')).toBe(video);
    expect(video.srcObject).toBe(localStream);
  });

  it('survives ten rapid camera toggles and ends with the self-view attached', () => {
    const localStream = makeStream('local');
    const { container, update } = renderModal({ localStream });
    for (let i = 0; i < 10; i += 1) update({ isVideoOff: i % 2 === 0 });
    update({ isVideoOff: false });
    expect(videoOf(container, 'me').srcObject).toBe(localStream);
    expect(hasPlaceholder(container, 'me')).toBe(false);
  });

  it('shows the remote camera-off state from call.mute_update, keeps audio playing, and recovers', () => {
    const remoteStreams = streamsFor('peer-1');
    const base = { remoteStreams, participants: [me, { user_id: 'peer-1', username: 'peer' }] };
    const { container, update } = renderModal(base);
    const remote = remoteStreams['peer-1'].stream;
    expect(hasPlaceholder(container, 'peer-1')).toBe(false);
    expect(videoOf(container, 'peer-1').srcObject).toBe(remote);

    update({ ...base, participants: [me, { user_id: 'peer-1', username: 'peer', isVideoOff: true }] });
    expect(hasPlaceholder(container, 'peer-1')).toBe(true);
    // The element stays mounted and attached so the remote audio keeps playing.
    expect(videoOf(container, 'peer-1').srcObject).toBe(remote);

    update({ ...base, participants: [me, { user_id: 'peer-1', username: 'peer', isVideoOff: false }] });
    expect(hasPlaceholder(container, 'peer-1')).toBe(false);
  });
});

describe('remoteMediaState', () => {
  it('reads P2P state by peer ID and SFU state by the entry user ID', () => {
    const participants = [
      { user_id: 'a', isMuted: true },
      { user_id: 'b', isVideoOff: true },
    ];
    const stream = {};
    expect(remoteMediaState(participants, 'a', { stream })).toEqual({ isMuted: true, isScreenSharing: false, isVideoOff: false });
    expect(remoteMediaState(participants, 'stream-123', { stream, userId: 'b' })).toEqual({ isMuted: false, isScreenSharing: false, isVideoOff: true });
    expect(remoteMediaState(participants, 'x', { stream: null })).toEqual({ isMuted: false, isScreenSharing: false, isVideoOff: true });
  });
});


describe('VideoCallModal layouts', () => {
  it('shows the waiting screen with a self-view picture-in-picture when alone', () => {
    const { container } = renderModal({ participants: [me] });
    expect(screen.getByText('Waiting for others to join...')).toBeTruthy();
    expect(container.querySelector('[data-testid="pip"] [data-tile="tile:me"]')).toBeTruthy();
  });

  it('1:1: remote fills the stage and self is a picture-in-picture', () => {
    const { container } = renderModal({ remoteStreams: streamsFor('bob'), participants: [me, ...peers('bob')] });
    expect(container.querySelector('[data-testid="onetoone-layout"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="pip"] [data-tile="tile:me"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="pip"] [data-tile="tile:bob"]')).toBeNull();
  });

  it('group of three: equal-tile grid with every participant', () => {
    const { container } = renderModal({ remoteStreams: streamsFor('bob', 'cara'), participants: [me, ...peers('bob', 'cara')] });
    const grid = container.querySelector('[data-testid="grid-layout"]');
    expect(grid.querySelectorAll('[data-tile]')).toHaveLength(3);
  });

  it('shows a placeholder tile for someone who joined but has no media yet, without a duplicate once it arrives', () => {
    const { container, update } = renderModal({ remoteStreams: streamsFor('bob'), participants: [me, ...peers('bob', 'cara')] });
    expect(hasPlaceholder(container, 'cara')).toBe(true);
    update({ remoteStreams: streamsFor('bob', 'cara'), participants: [me, ...peers('bob', 'cara')] });
    expect(container.querySelectorAll('[data-tile="tile:cara"]')).toHaveLength(1);
    expect(hasPlaceholder(container, 'cara')).toBe(false);
  });

  it('presentation: the remote sharer is staged and labelled, everyone else is in the filmstrip', () => {
    const remoteStreams = streamsFor('bob', 'cara');
    const participants = [me, { user_id: 'bob', username: 'Bob', isScreenSharing: true, screenSharingSince: 5 }, ...peers('cara')];
    const { container } = renderModal({ remoteStreams, participants });

    const stage = container.querySelector('[data-testid="stage"]');
    expect(stage.querySelector('[data-tile="tile:bob"]')).toBeTruthy();
    expect(screen.getByText('Bob is presenting')).toBeTruthy();
    const strip = container.querySelector('[data-testid="filmstrip"]');
    expect(strip.querySelector('[data-tile="tile:me"]')).toBeTruthy();
    expect(strip.querySelector('[data-tile="tile:cara"]')).toBeTruthy();
    expect(videoOf(container, 'bob').style.objectFit).toBe('contain');
  });

  it('presentation for the presenter: own preview on the stage with Stop presenting', () => {
    const onToggleScreenShare = vi.fn();
    const screenStream = makeStream('screen');
    const { container } = renderModal({
      remoteStreams: streamsFor('bob'),
      participants: [me, ...peers('bob')],
      isScreenSharing: true,
      screenStream,
      screenSharingSince: 10,
      canScreenShare: true,
      onToggleScreenShare,
    });
    expect(container.querySelector('[data-testid="stage"] [data-tile="tile:me"]')).toBeTruthy();
    expect(screen.getByText('You are presenting')).toBeTruthy();
    expect(videoOf(container, 'me').srcObject).toBe(screenStream);
    expect(videoOf(container, 'me').style.transform).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Stop presenting' }));
    expect(onToggleScreenShare).toHaveBeenCalledTimes(1);
  });

  it('keeps a tile playing on the same <video> element when it moves from the grid to the stage', () => {
    const remoteStreams = streamsFor('bob', 'cara');
    const participants = [me, ...peers('bob', 'cara')];
    const { container, update } = renderModal({ remoteStreams, participants });
    const bobVideo = videoOf(container, 'bob');
    expect(container.querySelector('[data-testid="grid-layout"]')).toBeTruthy();

    update({ remoteStreams, participants: [me, { user_id: 'bob', username: 'Bob', isScreenSharing: true, screenSharingSince: 1 }, ...peers('cara')] });
    expect(container.querySelector('[data-testid="stage"] [data-tile="tile:bob"]')).toBeTruthy();
    expect(videoOf(container, 'bob')).toBe(bobVideo);
    expect(bobVideo.srcObject).toBe(remoteStreams.bob.stream);
    expect(bobVideo.isConnected).toBe(true);
  });

  it('pin: click pins to the stage, clicking again unpins; the pin goes away with the tile', () => {
    const remoteStreams = streamsFor('bob', 'cara');
    const participants = [me, ...peers('bob', 'cara')];
    const { container, update } = renderModal({ remoteStreams, participants });

    fireEvent.click(screen.getByRole('button', { name: 'Pin Cara' }));
    expect(container.querySelector('[data-testid="stage"] [data-tile="tile:cara"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="spotlight-layout"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Unpin Cara' }));
    expect(container.querySelector('[data-testid="grid-layout"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pin Cara' }));
    update({ remoteStreams: streamsFor('bob'), participants: [me, ...peers('bob')] });
    expect(container.querySelector('[data-testid="onetoone-layout"]')).toBeTruthy();
    update({ remoteStreams, participants });
    expect(container.querySelector('[data-testid="grid-layout"]')).toBeTruthy();
  });

  it('layout menu: Grid forces the grid during a share, Spotlight and Auto are selectable', () => {
    const remoteStreams = streamsFor('bob', 'cara');
    const participants = [me, { user_id: 'bob', username: 'Bob', isScreenSharing: true, screenSharingSince: 1 }, ...peers('cara')];
    const { container } = renderModal({ remoteStreams, participants });
    expect(container.querySelector('[data-testid="presentation-layout"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Layout: Auto' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Grid/ }));
    expect(container.querySelector('[data-testid="grid-layout"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Layout: Grid' }));
    expect(screen.getAllByRole('menuitemradio').map((el) => el.textContent)).toEqual(['Auto', 'Grid', 'Spotlight']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Auto/ }));
    expect(container.querySelector('[data-testid="presentation-layout"]')).toBeTruthy();
  });

  it('keeps the existing controls working', () => {
    const props = { onToggleMute: vi.fn(), onToggleVideo: vi.fn(), onEndCall: vi.fn(), onClose: vi.fn() };
    renderModal(props);
    fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn off camera' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave call' }));
    expect(props.onToggleMute).toHaveBeenCalled();
    expect(props.onToggleVideo).toHaveBeenCalled();
    expect(props.onEndCall).toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalled();
  });

  it('fullscreen toggle requests fullscreen on the call container', () => {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const { container } = renderModal({});
    container.querySelector('[role="dialog"]').requestFullscreen = requestFullscreen;
    fireEvent.click(screen.getByRole('button', { name: 'Enter fullscreen' }));
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
  });
});

describe('VideoCallModal when somebody leaves', () => {
  it('removes the leaver’s tile and re-flows the grid', () => {
    const three = { remoteStreams: streamsFor('bob', 'cara'), participants: [me, ...peers('bob', 'cara')] };
    const { container, update } = renderModal(three);
    expect(container.querySelectorAll('[data-testid="grid-layout"] [data-tile]')).toHaveLength(3);

    update({ remoteStreams: streamsFor('cara'), participants: [me, ...peers('cara')], lastLeft: { userId: 'bob', username: 'Bob', at: 1 } });
    expect(tile(container, 'bob')).toBeNull();
    expect(container.querySelector('[data-testid="onetoone-layout"]')).toBeTruthy();
    expect(screen.getByText('Bob left the call')).toBeTruthy();
  });

  it('returns to the automatic layout when the presenter leaves', () => {
    const remoteStreams = streamsFor('bob', 'cara');
    const sharing = [me, { user_id: 'bob', username: 'Bob', isScreenSharing: true, screenSharingSince: 1 }, ...peers('cara')];
    const { container, update } = renderModal({ remoteStreams, participants: sharing });
    expect(container.querySelector('[data-testid="presentation-layout"]')).toBeTruthy();

    update({ remoteStreams: streamsFor('cara'), participants: [me, ...peers('cara')] });
    expect(container.querySelector('[data-testid="presentation-layout"]')).toBeNull();
    expect(container.querySelector('[data-testid="onetoone-layout"]')).toBeTruthy();
  });

  it('1:1: shows "<name> left the call" instead of a frozen remote frame', () => {
    const { container, update } = renderModal({ remoteStreams: streamsFor('bob'), participants: [me, ...peers('bob')] });
    update({ remoteStreams: {}, participants: [me], callState: 'ended', lastLeft: { userId: 'bob', username: 'Bob', at: 1 } });
    expect(tile(container, 'bob')).toBeNull();
    expect(screen.getAllByText('Bob left the call').length).toBeGreaterThan(0);
  });

  it('shows a camera-off placeholder, not a frozen frame, when a remote video track mutes', () => {
    const track = Object.assign(new EventTarget(), { readyState: 'live', muted: false });
    const stream = Object.assign(new EventTarget(), { id: 's', getVideoTracks: () => [track], getTracks: () => [track], getAudioTracks: () => [] });
    const { container } = renderModal({ remoteStreams: { bob: { stream, username: 'Bob' } }, participants: [me, ...peers('bob')] });
    expect(hasPlaceholder(container, 'bob')).toBe(false);
    act(() => { track.muted = true; track.dispatchEvent(new Event('mute')); });
    expect(hasPlaceholder(container, 'bob')).toBe(true);
  });
});

describe('VideoCallModal active speaker', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('rings the speaking tile after a poll, holds through a short pause, then clears', async () => {
    let level = 0.3;
    const getAudioLevels = vi.fn(async () => ({ bob: level }));
    const { container } = renderModal({
      remoteStreams: streamsFor('bob', 'cara'),
      participants: [me, ...peers('bob', 'cara')],
      getAudioLevels,
    });
    const speaking = (id) => tile(container, id).dataset.speaking;
    expect(speaking('bob')).toBe('false');

    await act(async () => { await vi.advanceTimersByTimeAsync(260); });
    expect(speaking('bob')).toBe('true');
    expect(speaking('cara')).toBe('false');

    level = 0;
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(speaking('bob')).toBe('true'); // hysteresis: two quiet polls are not enough
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(speaking('bob')).toBe('false');
    // Grid tiles never move because of speech.
    expect(container.querySelector('[data-testid="grid-layout"]')).toBeTruthy();
  });
});

describe('VideoCallModal screen sharing', () => {
  it('shows the share button only when sharing is available and wires it to the toggle', () => {
    const onToggleScreenShare = vi.fn();
    const { update } = renderModal({ canScreenShare: false, onToggleScreenShare });
    expect(screen.queryByTitle('Share screen')).toBeNull();

    update({ canScreenShare: true });
    fireEvent.click(screen.getByTitle('Share screen'));
    expect(onToggleScreenShare).toHaveBeenCalledTimes(1);

    update({ canScreenShare: true, isScreenSharing: true });
    expect(screen.getByTitle('Stop sharing')).toBeTruthy();
  });

  it('shows the screen in the self-view, letterboxed and unmirrored, even with the camera off', () => {
    const screenStream = makeStream('screen');
    const { container } = renderModal({ isScreenSharing: true, screenStream, isVideoOff: true, screenSharingSince: 1 });
    const video = videoOf(container, 'me');
    expect(video.srcObject).toBe(screenStream);
    expect(video.style.objectFit).toBe('contain');
    expect(video.style.transform).toBe('');
    expect(hasPlaceholder(container, 'me')).toBe(false);
  });

  it('renders a remote sharer letterboxed even with their camera off, and the avatar returns after the share', () => {
    const remoteStreams = streamsFor('bob');
    const { container, update } = renderModal({ remoteStreams, participants: [me, ...peers('bob')] });
    expect(videoOf(container, 'bob').style.objectFit).toBe('cover');

    update({ remoteStreams, participants: [me, { user_id: 'bob', username: 'Bob', isScreenSharing: true, screenSharingSince: 2, isVideoOff: true }] });
    expect(screen.getByText('Bob is presenting')).toBeTruthy();
    expect(videoOf(container, 'bob').style.objectFit).toBe('contain');
    expect(hasPlaceholder(container, 'bob')).toBe(false);

    update({ remoteStreams, participants: [me, { user_id: 'bob', username: 'Bob', isScreenSharing: false, isVideoOff: true }] });
    expect(hasPlaceholder(container, 'bob')).toBe(true);
    expect(screen.queryByText('Bob is presenting')).toBeNull();
  });
});
