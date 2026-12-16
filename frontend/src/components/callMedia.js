/**
 * Mute / camera state a remote participant reported through call.mute_update.
 * P2P streams are keyed by user ID; SFU streams carry the user ID on the entry.
 */
export function remoteMediaState(participants, peerId, entry) {
  const participant = participants?.find((p) => p.user_id === (entry?.userId || peerId));
  return {
    isMuted: Boolean(participant?.isMuted),
    isVideoOff: !entry?.stream || Boolean(participant?.isVideoOff),
  };
}
