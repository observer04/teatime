import React from 'react';
import { advanceSpeaking, pickActiveSpeaker, POLL_INTERVAL_MS } from './speaking';

/**
 * Polls `readLevels()` (resolves to { id: level }) every 250 ms and exposes who is speaking.
 * `speakingIds` is a stable string (comma-joined) so consumers only re-render when it changes.
 * `excludeFromActive` keeps the local user out of the active-speaker pick (it still glows).
 */
export function useActiveSpeaker(readLevels, { enabled = true, excludeFromActive = null } = {}) {
  const [result, setResult] = React.useState({ speaking: '', active: null });
  const statesRef = React.useRef({});
  const activeRef = React.useRef(null);
  const readRef = React.useRef(readLevels);
  const excludeRef = React.useRef(excludeFromActive);
  React.useEffect(() => {
    readRef.current = readLevels;
    excludeRef.current = excludeFromActive;
  });

  React.useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const levels = (await readRef.current?.()) || {};
        if (cancelled) return;
        statesRef.current = advanceSpeaking(statesRef.current, levels);
        const states = statesRef.current;
        const remoteStates = Object.fromEntries(
          Object.entries(states).filter(([id]) => id !== excludeRef.current),
        );
        activeRef.current = pickActiveSpeaker(activeRef.current, remoteStates, levels);
        const speaking = Object.keys(states).filter((id) => states[id].speaking).sort().join(',');
        setResult((prev) => (
          prev.speaking === speaking && prev.active === activeRef.current
            ? prev
            : { speaking, active: activeRef.current }
        ));
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled]);

  const speakingIds = React.useMemo(
    () => new Set(result.speaking ? result.speaking.split(',') : []),
    [result.speaking],
  );
  return { speakingIds, activeSpeakerId: result.active };
}
