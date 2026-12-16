import { describe, it, expect } from 'vitest';
import { selectCallLayout, latestSharerId, gridDimensions } from '../layout';

const WIDE = { width: 1280, height: 720 };
const NARROW = { width: 390, height: 844 };

const people = (n, sharing = {}) => ['me', ...Array.from({ length: n - 1 }, (_, i) => `p${i + 1}`)].map((id) => ({
  id,
  isScreenSharing: id in sharing,
  screenSharingSince: sharing[id] ?? null,
}));

const select = (args) => selectCallLayout({ localId: 'me', viewport: WIDE, ...args });

describe('selectCallLayout: grid', () => {
  it.each([
    [3, 2, 2],
    [4, 2, 2],
    [5, 3, 2],
    [6, 3, 2],
    [7, 3, 3],
    [9, 3, 3],
  ])('%i tiles use %i columns x %i rows', (n, cols, rows) => {
    const layout = select({ participants: people(n) });
    expect(layout.mode).toBe('grid');
    expect(layout.gridIds).toHaveLength(n);
    expect(layout.grid).toMatchObject({ cols, rows, scroll: false });
  });

  it('scrolls past nine tiles', () => {
    const layout = select({ participants: people(12) });
    expect(layout.grid).toMatchObject({ cols: 3, rows: 4, scroll: true });
  });

  it('puts two tiles side by side, or stacked on a portrait phone, when the grid is forced', () => {
    expect(select({ participants: people(2), preference: 'grid' }).grid).toMatchObject({ cols: 2, rows: 1 });
    expect(select({ participants: people(2), preference: 'grid', viewport: NARROW }).grid).toMatchObject({ cols: 1, rows: 2 });
  });

  it('uses two columns on a portrait phone for 3 to 9 tiles', () => {
    expect(select({ participants: people(6), viewport: NARROW }).grid).toMatchObject({ cols: 2, rows: 3 });
    expect(gridDimensions(1)).toMatchObject({ cols: 1, rows: 1 });
  });

  it('does not reorder tiles when somebody speaks', () => {
    const participants = people(4);
    const quiet = select({ participants });
    const speaking = select({ participants, activeSpeakerId: 'p3' });
    expect(speaking.gridIds).toEqual(quiet.gridIds);
    expect(speaking.mode).toBe('grid');
  });
});

describe('selectCallLayout: 1:1', () => {
  it('puts the remote on the stage and self in a picture-in-picture', () => {
    const layout = select({ participants: people(2) });
    expect(layout).toMatchObject({ mode: 'oneToOne', stageId: 'p1', pipId: 'me', stripIds: [] });
  });

  it('switches to presentation when the remote shares, and when self shares', () => {
    expect(select({ participants: people(2, { p1: 10 }), screenSharerId: 'p1' })).toMatchObject({
      mode: 'presentation', stageId: 'p1', stripIds: ['me'], presenterIsLocal: false,
    });
    expect(select({ participants: people(2, { me: 10 }), screenSharerId: 'me' })).toMatchObject({
      mode: 'presentation', stageId: 'me', stripIds: ['p1'], presenterIsLocal: true, stageIsScreen: true,
    });
  });
});

describe('selectCallLayout: presentation', () => {
  it('stages the sharer; everyone else, self included, goes in the filmstrip', () => {
    const layout = select({ participants: people(4, { p2: 5 }), screenSharerId: 'p2' });
    expect(layout).toMatchObject({ mode: 'presentation', stageId: 'p2', stageIsScreen: true, presenterId: 'p2' });
    expect(layout.stripIds).toEqual(['me', 'p1', 'p3']);
  });

  it('places the strip on the right on wide screens and at the bottom on narrow ones', () => {
    const participants = people(3, { p1: 5 });
    expect(select({ participants, screenSharerId: 'p1' }).stripPosition).toBe('right');
    expect(select({ participants, screenSharerId: 'p1', viewport: NARROW }).stripPosition).toBe('bottom');
  });

  it('keeps the local presenter on the stage with their own preview', () => {
    const layout = select({ participants: people(3, { me: 5 }), screenSharerId: 'me' });
    expect(layout).toMatchObject({ mode: 'presentation', stageId: 'me', presenterIsLocal: true });
    expect(layout.stripIds).toEqual(['p1', 'p2']);
  });

  it('takes the most recent of several sharers to the stage and strips the others (leading the strip)', () => {
    const participants = people(4, { p1: 100, p3: 200 });
    const sharerId = latestSharerId(participants);
    expect(sharerId).toBe('p3');
    const layout = select({ participants, screenSharerId: sharerId });
    expect(layout.stageId).toBe('p3');
    expect(layout.stripIds).toEqual(['p1', 'me', 'p2']);
  });

  it('wins over the grid preference only in auto mode', () => {
    const participants = people(3, { p1: 5 });
    expect(select({ participants, screenSharerId: 'p1', preference: 'grid' }).mode).toBe('grid');
    expect(select({ participants, screenSharerId: 'p1', preference: 'spotlight' }).mode).toBe('presentation');
  });
});

describe('selectCallLayout: transitions', () => {
  it('share starts: grid -> presentation; share stops: back to grid', () => {
    const before = people(3);
    const during = people(3, { p1: 50 });
    expect(select({ participants: before }).mode).toBe('grid');
    expect(select({ participants: during, screenSharerId: latestSharerId(during) }).mode).toBe('presentation');
    expect(select({ participants: before, screenSharerId: latestSharerId(before) }).mode).toBe('grid');
  });

  it('share stops in a 1:1: presentation -> picture-in-picture', () => {
    expect(select({ participants: people(2, { p1: 1 }), screenSharerId: 'p1' }).mode).toBe('presentation');
    expect(select({ participants: people(2) }).mode).toBe('oneToOne');
  });

  it('a second share takes over the stage and the first sharer moves to the strip', () => {
    const first = people(3, { p1: 100 });
    const both = people(3, { p1: 100, p2: 300 });
    expect(select({ participants: first, screenSharerId: latestSharerId(first) }).stageId).toBe('p1');
    const layout = select({ participants: both, screenSharerId: latestSharerId(both) });
    expect(layout.stageId).toBe('p2');
    expect(layout.stripIds).toContain('p1');
  });

  it('when the stage sharer stops, the earlier sharer comes back to the stage', () => {
    const remaining = people(3, { p1: 100 });
    expect(select({ participants: remaining, screenSharerId: latestSharerId(remaining) }).stageId).toBe('p1');
  });
});

describe('selectCallLayout: pin', () => {
  it('pins a tile to the stage with the filmstrip beside it, and unpinning restores the grid', () => {
    const participants = people(4);
    const pinned = select({ participants, pinnedId: 'p2' });
    expect(pinned).toMatchObject({ mode: 'spotlight', stageId: 'p2', stripIds: ['me', 'p1', 'p3'], stripPosition: 'right' });
    expect(select({ participants, pinnedId: null }).mode).toBe('grid');
  });

  it('pins in a 1:1 as spotlight with the other person in the strip', () => {
    expect(select({ participants: people(2), pinnedId: 'me' })).toMatchObject({ mode: 'spotlight', stageId: 'me', stripIds: ['p1'] });
  });

  it('overrides the active speaker', () => {
    const layout = select({ participants: people(4), pinnedId: 'p1', activeSpeakerId: 'p3', preference: 'spotlight' });
    expect(layout.stageId).toBe('p1');
  });

  it('a share that starts after the pin takes the stage', () => {
    const participants = people(4, { p3: 500 });
    const layout = select({ participants, screenSharerId: 'p3', pinnedId: 'p1', pinnedAt: 400 });
    expect(layout).toMatchObject({ mode: 'presentation', stageId: 'p3' });
  });

  it('an explicit pin made after the share started wins, keeping the sharer in the strip', () => {
    const participants = people(4, { p3: 500 });
    const layout = select({ participants, screenSharerId: 'p3', pinnedId: 'p1', pinnedAt: 600 });
    expect(layout).toMatchObject({ mode: 'spotlight', stageId: 'p1' });
    expect(layout.stripIds[0]).toBe('p3');
  });

  it('pinning the sharer keeps presentation mode', () => {
    expect(select({ participants: people(3, { p1: 5 }), screenSharerId: 'p1', pinnedId: 'p1', pinnedAt: 9 }).mode).toBe('presentation');
  });

  it('ignores a pin on somebody who left, and a sharer who is not in the call', () => {
    const layout = select({ participants: people(3), pinnedId: 'gone', screenSharerId: 'gone-too' });
    expect(layout.mode).toBe('grid');
  });
});

describe('selectCallLayout: spotlight preference', () => {
  it('follows the active speaker, falling back to the first remote', () => {
    const participants = people(4);
    expect(select({ participants, preference: 'spotlight', activeSpeakerId: 'p2' }).stageId).toBe('p2');
    expect(select({ participants, preference: 'spotlight' }).stageId).toBe('p1');
  });
});

describe('selectCallLayout: degenerate input', () => {
  it('handles an empty room and a lone participant', () => {
    expect(select({ participants: [] }).mode).toBe('grid');
    expect(select({ participants: people(1) })).toMatchObject({ mode: 'grid', gridIds: ['me'] });
  });
});
