/**
 * Mute / camera state a remote participant reported through call.mute_update.
 * P2P streams are keyed by user ID; SFU streams carry the user ID on the entry.
 * While a participant shares their screen the tile always shows video, whatever the state of
 * their camera, because the screen track replaces the camera track on the wire.
 */
export function remoteMediaState(participants, peerId, entry) {
  const participant = participants?.find((p) => p.user_id === (entry?.userId || peerId));
  const isScreenSharing = Boolean(participant?.isScreenSharing);
  return {
    isMuted: Boolean(participant?.isMuted),
    isScreenSharing,
    isVideoOff: !entry?.stream || (Boolean(participant?.isVideoOff) && !isScreenSharing),
  };
}
