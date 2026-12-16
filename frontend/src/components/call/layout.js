/**
 * Pure layout engine for the call screen (Meet / Zoom conventions).
 *
 * Modes:
 *  - presentation: somebody shares their screen; the most recent sharer is on the stage and
 *    everyone else (self included) is in the filmstrip.
 *  - spotlight:    one tile is pinned (or chosen by the Spotlight preference) and fills the stage.
 *  - oneToOne:     two people, nobody sharing, nothing pinned: remote fills the stage, self is a
 *                  picture-in-picture.
 *  - grid:         equal 16:9 tiles.
 */

export const PREFERENCES = ['auto', 'grid', 'spotlight'];

/** Viewport widths at or above this get a vertical filmstrip on the right, narrower ones a bottom strip. */
export const WIDE_VIEWPORT = 768;

/** Id of the most recent sharer, or null. Each participant: { id, isScreenSharing, screenSharingSince }. */
export function latestSharerId(participants = []) {
  let best = null;
  participants.forEach((p, index) => {
    if (!p.isScreenSharing) return;
    const since = p.screenSharingSince ?? 0;
    // Later start wins; among equal (unknown) times the later entry wins.
    if (!best || since >= best.since) best = { id: p.id, since, index };
  });
  return best ? best.id : null;
}

/** Grid dimensions for n equal tiles; portrait screens use at most two columns. */
export function gridDimensions(count, { portrait = false } = {}) {
  const n = Math.max(count, 1);
  let cols;
  if (n === 1) cols = 1;
  else if (n === 2) cols = portrait ? 1 : 2;
  else if (n <= 4) cols = 2;
  else if (portrait) cols = 2;
  else cols = 3;
  const rows = Math.ceil(n / cols);
  const maxRows = portrait ? 4 : 3;
  return { cols, rows, scroll: rows > maxRows };
}

function stripPositionFor(viewport) {
  return (viewport?.width ?? WIDE_VIEWPORT) >= WIDE_VIEWPORT ? 'right' : 'bottom';
}

/**
 * @param {object}   args
 * @param {Array}    args.participants       every tile, local included: { id, isScreenSharing?, screenSharingSince? }
 * @param {string}   args.localId
 * @param {?string}  args.screenSharerId     the sharer on stage (see latestSharerId); null when nobody shares
 * @param {?string}  args.pinnedId
 * @param {?string}  args.activeSpeakerId
 * @param {{width:number,height:number}} args.viewport
 * @param {'auto'|'grid'|'spotlight'} [args.preference]
 * @param {?number}  [args.pinnedAt]         when the pin was set; a pin made after the share started wins over it
 */
export function selectCallLayout({
  participants = [],
  localId,
  screenSharerId = null,
  pinnedId = null,
  activeSpeakerId = null,
  viewport = { width: 1280, height: 720 },
  preference = 'auto',
  pinnedAt = null,
}) {
  const ids = participants.map((p) => p.id);
  const known = new Set(ids);
  const sharerId = screenSharerId && known.has(screenSharerId) ? screenSharerId : null;
  const pinned = pinnedId && known.has(pinnedId) ? pinnedId : null;
  const portrait = (viewport?.height ?? 0) > (viewport?.width ?? 0);
  const stripPosition = stripPositionFor(viewport);
  const byId = new Map(participants.map((p) => [p.id, p]));

  const staged = (mode, stageId) => {
    // Other sharers lead the strip, then everyone else in a stable order (never reshuffled by speech).
    const rest = ids.filter((id) => id !== stageId);
    const stripIds = [
      ...rest.filter((id) => byId.get(id)?.isScreenSharing),
      ...rest.filter((id) => !byId.get(id)?.isScreenSharing),
    ];
    return {
      mode,
      stageId,
      stageIsScreen: Boolean(byId.get(stageId)?.isScreenSharing),
      presenterId: sharerId,
      presenterIsLocal: sharerId != null && sharerId === localId,
      stripIds,
      stripPosition,
      gridIds: [],
      grid: null,
      pipId: null,
    };
  };

  const gridLayout = () => ({
    mode: 'grid',
    stageId: null,
    stageIsScreen: false,
    presenterId: sharerId,
    presenterIsLocal: sharerId != null && sharerId === localId,
    stripIds: [],
    stripPosition: null,
    gridIds: ids,
    grid: gridDimensions(ids.length, { portrait }),
    pipId: null,
  });

  if (ids.length === 0) return gridLayout();
  if (preference === 'grid') return gridLayout();

  // A pin overrides the automatic choice, except that a share which started after the pin takes the stage.
  const pinWins = pinned != null && (
    sharerId == null
    || sharerId === pinned
    || pinnedAt == null
    || pinnedAt >= (byId.get(sharerId)?.screenSharingSince ?? 0)
  );

  if (pinWins) {
    return staged(sharerId === pinned ? 'presentation' : 'spotlight', pinned);
  }
  if (sharerId) return staged('presentation', sharerId);

  if (preference === 'spotlight') {
    const remoteFallback = ids.find((id) => id !== localId);
    const stageId = (activeSpeakerId && known.has(activeSpeakerId) && activeSpeakerId)
      || remoteFallback
      || ids[0];
    return staged('spotlight', stageId);
  }

  if (ids.length === 2 && known.has(localId)) {
    const remoteId = ids.find((id) => id !== localId);
    return {
      ...gridLayout(),
      mode: 'oneToOne',
      stageId: remoteId,
      gridIds: [],
      grid: null,
      pipId: localId,
    };
  }

  return gridLayout();
}
