/** Up to two initials for an avatar placeholder. */
export function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Key of the local microphone in the audio-level map useWebRTC.getAudioLevels resolves to. */
export const LOCAL_LEVEL_KEY = '__local__';
