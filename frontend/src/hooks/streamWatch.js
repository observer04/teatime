/**
 * Calls onGone() once a remote stream has nothing left to show: the sender removed its last
 * track (stream "removetrack") or every track ended. A remote participant who leaves must not
 * leave a tile frozen on its last frame, even when the leave event itself never arrives.
 *
 * Returns an unsubscribe function. Works on anything shaped like a MediaStream (jsdom has none).
 */
export function watchStreamEnd(stream, onGone) {
  if (!stream || typeof stream.addEventListener !== 'function') return () => {};

  let done = false;
  const cleanups = [];
  const watched = new Set();

  const check = () => {
    if (done) return;
    const tracks = stream.getTracks();
    if (tracks.length === 0 || tracks.every((t) => t.readyState === 'ended')) {
      done = true;
      cleanups.splice(0).forEach((fn) => fn());
      onGone();
    }
  };

  const watchTrack = (track) => {
    if (watched.has(track) || typeof track.addEventListener !== 'function') return;
    watched.add(track);
    track.addEventListener('ended', check);
    cleanups.push(() => track.removeEventListener('ended', check));
  };

  stream.getTracks().forEach(watchTrack);
  const onAdd = (event) => event.track && watchTrack(event.track);
  stream.addEventListener('addtrack', onAdd);
  stream.addEventListener('removetrack', check);
  cleanups.push(() => {
    stream.removeEventListener('addtrack', onAdd);
    stream.removeEventListener('removetrack', check);
  });

  return () => {
    done = true;
    cleanups.splice(0).forEach((fn) => fn());
  };
}
