import { describe, it, expect } from 'vitest';
import {
  nextSpeakingState, advanceSpeaking, pickActiveSpeaker, SILENT, ON_LEVEL, OFF_LEVEL, HOLD_POLLS,
} from '../speaking';

const run = (levels) => levels.reduce(
  (acc, level) => {
    const state = nextSpeakingState(acc.state, level);
    return { state, trace: [...acc.trace, state.speaking] };
  },
  { state: SILENT, trace: [] },
).trace;

describe('speaking hysteresis', () => {
  it('starts speaking at the on threshold, not below it', () => {
    expect(run([ON_LEVEL / 2, ON_LEVEL])).toEqual([false, true]);
  });

  it('does not drop out while the level sits between the off and on thresholds', () => {
    const between = (ON_LEVEL + OFF_LEVEL) / 2;
    expect(run([0.2, between, between, between, between, between])).toEqual([true, true, true, true, true, true]);
  });

  it('does not flicker through short pauses between words', () => {
    const trace = run([0.2, 0, 0, 0.2, 0, 0, 0.2]);
    expect(trace).toEqual([true, true, true, true, true, true, true]);
  });

  it('stops only after HOLD_POLLS consecutive quiet polls', () => {
    const quiet = Array(HOLD_POLLS).fill(0);
    const trace = run([0.2, ...quiet]);
    expect(trace.slice(0, HOLD_POLLS)).toEqual(Array(HOLD_POLLS).fill(true));
    expect(trace.at(-1)).toBe(false);
  });

  it('a level just under the on threshold cannot start speech, so noise does not trigger the ring', () => {
    expect(run(Array(10).fill(ON_LEVEL * 0.9)).some(Boolean)).toBe(false);
  });
});

describe('advanceSpeaking and pickActiveSpeaker', () => {
  it('tracks several participants and treats a missing level as silence', () => {
    let states = advanceSpeaking({}, { a: 0.3, b: 0.001 });
    expect(states.a.speaking).toBe(true);
    expect(states.b.speaking).toBe(false);
    for (let i = 0; i < HOLD_POLLS; i += 1) states = advanceSpeaking(states, { b: 0.001 });
    expect(states.a?.speaking ?? false).toBe(false);
  });

  it('keeps the current speaker unless somebody is clearly louder, and returns null in silence', () => {
    const states = { a: { speaking: true, quiet: 0 }, b: { speaking: true, quiet: 0 } };
    expect(pickActiveSpeaker('a', states, { a: 0.2, b: 0.3 })).toBe('a');
    expect(pickActiveSpeaker('a', states, { a: 0.1, b: 0.5 })).toBe('b');
    expect(pickActiveSpeaker(null, states, { a: 0.2, b: 0.3 })).toBe('b');
    expect(pickActiveSpeaker('a', { a: SILENT }, { a: 0 })).toBeNull();
  });
});
