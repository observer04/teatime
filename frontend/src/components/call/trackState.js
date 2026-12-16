/** True when a stream has no video worth showing: no video track, all ended, or all muted (frozen/stopped). */
export function videoTrackOff(stream) {
  const tracks = stream?.getVideoTracks?.() ?? [];
  return tracks.length === 0 || tracks.every((t) => t.readyState === 'ended' || t.muted === true);
}
