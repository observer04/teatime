import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import CallTile, { VideoPoolProvider } from '../call/CallTile';
import { VideoPool } from '../call/videoPool';

const liveVideo = { readyState: 'live', muted: false };
const streamWith = (tracks) => ({ id: 's', getVideoTracks: () => tracks, getTracks: () => tracks });

function renderTile(props) {
  const pool = new VideoPool();
  const ui = (overrides) => (
    <VideoPoolProvider value={pool}>
      <CallTile tileKey="tile:a" name="Alice Smith" stream={streamWith([liveVideo])} {...props} {...overrides} />
    </VideoPoolProvider>
  );
  const utils = render(ui());
  return { pool, ...utils, update: (overrides) => utils.rerender(ui(overrides)) };
}

describe('CallTile chrome', () => {
  beforeEach(() => {
    window.HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  });

  it('shows the name and no placeholder or mute icon for a healthy participant', () => {
    renderTile({});
    expect(screen.getByText('Alice Smith')).toBeTruthy();
    expect(screen.queryByTestId('camera-off')).toBeNull();
    expect(screen.queryByLabelText('Microphone off')).toBeNull();
    expect(screen.queryByText('Presenting')).toBeNull();
  });

  it('renders the mic-off icon', () => {
    renderTile({ micMuted: true });
    expect(screen.getByLabelText('Microphone off')).toBeTruthy();
    expect(screen.getByRole('group').getAttribute('aria-label')).toContain('microphone off');
  });

  it('renders the camera-off avatar with initials instead of a black box', () => {
    renderTile({ camOff: true });
    const placeholder = screen.getByTestId('camera-off');
    expect(placeholder.textContent).toBe('AS');
    expect(placeholder.querySelector('[class*="bg-gradient"]')).toBeTruthy();
  });

  it('treats a remote video track that went muted, or ended, as camera off, and recovers on unmute', () => {
    const track = Object.assign(new EventTarget(), { readyState: 'live', muted: false });
    const stream = Object.assign(new EventTarget(), { id: 's', getVideoTracks: () => [track], getTracks: () => [track] });
    renderTile({ stream });
    expect(screen.queryByTestId('camera-off')).toBeNull();

    track.muted = true;
    fireEvent(track, new Event('mute'));
    expect(screen.getByTestId('camera-off')).toBeTruthy();

    track.muted = false;
    fireEvent(track, new Event('unmute'));
    expect(screen.queryByTestId('camera-off')).toBeNull();

    track.readyState = 'ended';
    fireEvent(track, new Event('ended'));
    expect(screen.getByTestId('camera-off')).toBeTruthy();
  });

  it('does not trust muted=true alone: Chrome leaves it set on some P2P tracks while frames flow', () => {
    const track = Object.assign(new EventTarget(), { readyState: 'live', muted: true });
    const stream = Object.assign(new EventTarget(), { id: 's', getVideoTracks: () => [track], getTracks: () => [track] });
    renderTile({ stream });
    expect(screen.queryByTestId('camera-off')).toBeNull();
  });

  it('follows a video track that joins the stream later without an addtrack event', () => {
    const tracks = [];
    const stream = Object.assign(new EventTarget(), { id: 's', getVideoTracks: () => tracks, getTracks: () => tracks });
    const { update } = renderTile({ stream });
    expect(screen.getByTestId('camera-off')).toBeTruthy();

    // The parent re-renders when ontrack fires for the new track.
    const video = Object.assign(new EventTarget(), { id: 'v1', readyState: 'live', muted: false });
    tracks.push(video);
    update({ stream });
    expect(screen.queryByTestId('camera-off')).toBeNull();

    video.muted = true;
    fireEvent(video, new Event('mute'));
    expect(screen.getByTestId('camera-off')).toBeTruthy();
  });

  describe('frozen video', () => {
    let frameCallback;
    beforeEach(() => {
      vi.useFakeTimers();
      frameCallback = null;
      window.HTMLVideoElement.prototype.requestVideoFrameCallback = vi.fn((cb) => { frameCallback = cb; return 1; });
      window.HTMLVideoElement.prototype.cancelVideoFrameCallback = vi.fn();
    });
    afterEach(() => {
      vi.useRealTimers();
      delete window.HTMLVideoElement.prototype.requestVideoFrameCallback;
      delete window.HTMLVideoElement.prototype.cancelVideoFrameCallback;
    });

    it('shows the avatar instead of the last frame once frames stop, and the video again when they resume', () => {
      renderTile({});
      expect(screen.queryByTestId('camera-off')).toBeNull();
      act(() => { frameCallback(); vi.advanceTimersByTime(2000); });
      expect(screen.queryByTestId('camera-off')).toBeNull();

      act(() => { vi.advanceTimersByTime(2500); });
      expect(screen.getByTestId('camera-off')).toBeTruthy();

      act(() => { frameCallback(); });
      expect(screen.queryByTestId('camera-off')).toBeNull();
    });

    it('never judges a shared screen (few frames) or the local camera as frozen', () => {
      const { update } = renderTile({ isScreen: true });
      act(() => { vi.advanceTimersByTime(10000); });
      expect(screen.queryByTestId('camera-off')).toBeNull();
      update({ isScreen: false, isLocal: true });
      act(() => { vi.advanceTimersByTime(10000); });
      expect(screen.queryByTestId('camera-off')).toBeNull();
    });
  });

  it('shows a stream without a video track as camera off', () => {
    renderTile({ stream: streamWith([]) });
    expect(screen.getByTestId('camera-off')).toBeTruthy();
  });

  it('renders the presenting badge, and keeps a shared screen letterboxed and unmirrored', () => {
    const { pool } = renderTile({ isScreen: true, isLocal: true, camOff: true });
    expect(screen.getByText('Presenting')).toBeTruthy();
    expect(screen.queryByTestId('camera-off')).toBeNull();
    const video = pool.get('tile:a', { muted: true });
    expect(video.style.objectFit).toBe('contain');
    expect(video.style.transform).toBe('');
  });

  it('mirrors the local camera and covers the tile', () => {
    const { pool } = renderTile({ isLocal: true });
    const video = pool.get('tile:a', { muted: true });
    expect(video.style.objectFit).toBe('cover');
    expect(video.style.transform).toBe('scaleX(-1)');
    expect(video.muted).toBe(true);
  });

  it('shows the presenter label and a Stop presenting button for the local presenter', () => {
    const onStop = vi.fn();
    const onPin = vi.fn();
    renderTile({ isScreen: true, isLocal: true, variant: 'stage', presenterLabel: 'You are presenting', onStopPresenting: onStop, onTogglePin: onPin });
    expect(screen.getByText('You are presenting')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop presenting' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onPin).not.toHaveBeenCalled();
  });

  it('shows a glowing ring state while speaking', () => {
    renderTile({ isSpeaking: true });
    expect(screen.getByRole('group').dataset.speaking).toBe('true');
    expect(screen.getByRole('group').className).toContain('shadow-[0_0_0_2px');
  });

  it('shows a reconnecting state unless the connection is up', () => {
    const { update } = renderTile({ connection: 'connected' });
    expect(screen.queryByTestId('reconnecting')).toBeNull();
    update({ connection: 'disconnected' });
    expect(screen.getByTestId('reconnecting').textContent).toContain('Reconnecting');
    update({ connection: 'connecting' });
    expect(screen.getByTestId('reconnecting').textContent).toContain('Connecting');
  });

  it('has a keyboard-accessible pin button that toggles, and does not double-fire with the tile click', () => {
    const onPin = vi.fn();
    const { update } = renderTile({ onTogglePin: onPin });
    const pin = screen.getByRole('button', { name: 'Pin Alice Smith' });
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pin);
    expect(onPin).toHaveBeenCalledTimes(1);

    update({ isPinned: true, onTogglePin: onPin });
    expect(screen.getByRole('button', { name: 'Unpin Alice Smith' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('group'));
    expect(onPin).toHaveBeenCalledTimes(2);
  });

  it('keeps the same <video> element (and stream) when the tile is moved to another parent', () => {
    const stream = streamWith([liveVideo]);
    const pool = new VideoPool();
    const tile = (key) => (
      <VideoPoolProvider value={pool}>
        <div key={key}><CallTile tileKey="tile:a" name="A" stream={stream} /></div>
      </VideoPoolProvider>
    );
    const { container, rerender } = render(tile('stage'));
    const before = container.querySelector('video');
    expect(before.srcObject).toBe(stream);
    rerender(tile('strip'));
    const after = container.querySelector('video');
    expect(after).toBe(before);
    expect(after.srcObject).toBe(stream);
    expect(container.querySelectorAll('video')).toHaveLength(1);
  });
});
