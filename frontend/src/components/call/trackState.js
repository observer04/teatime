/**
 * Camera-off detection for remote video.
 *
 * A remote track is "muted" until its first RTP packet, and Chrome leaves track.muted true on some
 * P2P tracks while frames flow (no unmute event ever fires), so the flag alone cannot mean
 * "camera off". A mute counts only when we saw the track go live and then fire "mute" (the sender
 * stopped, was removed or went inactive); an ended track always counts.
 */
const mutedByEvent = new WeakSet();

/** Listen for mute / unmute / ended on a track; returns the unsubscribe function. */
export function watchTrack(track, notify) {
  if (typeof track?.addEventListener !== 'function') return () => {};
  const onMute = () => { mutedByEvent.add(track); notify(); };
  const onUnmute = () => { mutedByEvent.delete(track); notify(); };
  track.addEventListener('mute', onMute);
  track.addEventListener('unmute', onUnmute);
  track.addEventListener('ended', notify);
  return () => {
    track.removeEventListener('mute', onMute);
    track.removeEventListener('unmute', onUnmute);
    track.removeEventListener('ended', notify);
  };
}

/** True when a stream has no video worth showing: no video track, or every one ended or went muted. */
export function videoTrackOff(stream) {
  const tracks = stream?.getVideoTracks?.() ?? [];
  return tracks.length === 0 || tracks.every((t) => t.readyState === 'ended' || (t.muted === true && mutedByEvent.has(t)));
}
