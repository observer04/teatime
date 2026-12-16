/**
 * Speaking detection with hysteresis, so the highlight does not flicker.
 * A participant starts "speaking" when their audio level reaches ON_LEVEL and stops only after
 * the level has stayed below OFF_LEVEL for HOLD_POLLS consecutive polls (about 750 ms at 250 ms).
 * Levels are RTP audioLevel values, 0 (silence) to 1 (full scale).
 */
export const ON_LEVEL = 0.02;
export const OFF_LEVEL = 0.008;
export const HOLD_POLLS = 3;
export const POLL_INTERVAL_MS = 250;

export const SILENT = Object.freeze({ speaking: false, quiet: 0 });

/** Next state for one participant after a poll. */
export function nextSpeakingState(prev = SILENT, level = 0, opts = {}) {
  const { on = ON_LEVEL, off = OFF_LEVEL, hold = HOLD_POLLS } = opts;
  if (!prev.speaking) {
    return level >= on ? { speaking: true, quiet: 0 } : SILENT;
  }
  if (level >= off) return { speaking: true, quiet: 0 };
  const quiet = prev.quiet + 1;
  return quiet >= hold ? SILENT : { speaking: true, quiet };
}

/**
 * Advance every participant's state. `levels` maps id -> level; ids missing from it count as silent.
 * Returns a new state map containing only participants still being tracked.
 */
export function advanceSpeaking(states, levels, opts) {
  const next = {};
  const ids = new Set([...Object.keys(states), ...Object.keys(levels)]);
  ids.forEach((id) => {
    const state = nextSpeakingState(states[id], levels[id] || 0, opts);
    if (state.speaking || state.quiet > 0 || levels[id] !== undefined) next[id] = state;
  });
  return next;
}

/**
 * The active speaker: stays with the current one while they keep speaking, unless somebody else
 * is more than twice as loud. Otherwise the loudest speaker; null when nobody is speaking.
 */
export function pickActiveSpeaker(currentId, states, levels) {
  const speakers = Object.keys(states).filter((id) => states[id].speaking);
  if (speakers.length === 0) return null;
  const loudest = speakers.reduce((a, b) => ((levels[b] || 0) > (levels[a] || 0) ? b : a));
  if (currentId && speakers.includes(currentId)) {
    return (levels[loudest] || 0) > 2 * (levels[currentId] || 0) ? loudest : currentId;
  }
  return loudest;
}
