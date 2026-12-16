import React from 'react';
import { remoteMediaState } from './callMedia';
import CallTile, { VideoPoolProvider } from './call/CallTile';
import { VideoPool } from './call/videoPool';
import { selectCallLayout, latestSharerId, PREFERENCES } from './call/layout';
import { useActiveSpeaker } from './call/useActiveSpeaker';
import { LOCAL_LEVEL_KEY } from './call/names';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  Maximize2,
  Minimize2,
  Users,
  ScreenShare,
  ScreenShareOff,
  LayoutGrid,
  Check,
  Move,
} from 'lucide-react';

const LAYOUT_LABELS = { auto: 'Auto', grid: 'Grid', spotlight: 'Spotlight' };
const GRID_GAP = 8;

/** Viewport size, kept current on resize and rotation. */
function useViewport() {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [viewport, setViewport] = React.useState(read);
  React.useEffect(() => {
    const onResize = () => setViewport(read());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);
  return viewport;
}

/** Content-box size of an element (0x0 until measured, and always in environments without ResizeObserver). */
function useElementSize(ref) {
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/**
 * Waiting/connecting screen when no remote participants
 */
function WaitingScreen({ conversationName, callState, leftName }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center rounded-2xl bg-gradient-to-br from-neutral-900 to-black">
      <div className={`mb-6 flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-purple-600 text-4xl font-bold uppercase text-white ${leftName ? '' : 'animate-pulse'}`}>
        {(leftName || conversationName)?.charAt(0) || '?'}
      </div>
      <h3 className="mb-2 text-xl font-semibold text-white">{leftName ? `${leftName} left the call` : conversationName}</h3>
      <p className="flex items-center gap-2 text-sm text-white/60">
        {leftName ? (
          'Closing the call...'
        ) : callState === 'connecting' ? (
          <>
            <span className="relative flex h-3 w-3">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-yellow-400 opacity-75"></span>
              <span className="relative inline-flex h-3 w-3 rounded-full bg-yellow-500"></span>
            </span>
            Connecting...
          </>
        ) : callState === 'ringing' ? (
          <>
            <span className="relative flex h-3 w-3">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-75"></span>
              <span className="relative inline-flex h-3 w-3 rounded-full bg-green-500"></span>
            </span>
            Ringing...
          </>
        ) : (
          <>
            <span className="relative flex h-3 w-3">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-400 opacity-75"></span>
              <span className="relative inline-flex h-3 w-3 rounded-full bg-blue-500"></span>
            </span>
            Waiting for others to join...
          </>
        )}
      </p>
    </div>
  );
}

/** Brief "<name> left" notice that removes itself; remounted (via key) for every new leave. */
function LeaveToast({ name }) {
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 4000);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div
      role="status"
      className="absolute left-1/2 top-16 z-30 -translate-x-1/2 rounded-full border border-white/10 bg-black/70 px-4 py-2 text-sm text-white backdrop-blur-xl animate-in fade-in slide-in-from-top-2"
      style={{ marginTop: 'env(safe-area-inset-top)' }}
    >
      {name ? `${name} left the call` : 'A participant left the call'}
    </div>
  );
}

const CORNERS = {
  'top-left': 'left-3 top-3',
  'top-right': 'right-3 top-3',
  'bottom-left': 'bottom-3 left-3',
  'bottom-right': 'bottom-3 right-3',
};

/** Self-view picture-in-picture: draggable, and it snaps to the nearest corner when released. */
function PipFrame({ children }) {
  const frameRef = React.useRef(null);
  const [corner, setCorner] = React.useState('bottom-right');
  const [drag, setDrag] = React.useState(null); // { dx, dy } while dragging
  const start = React.useRef(null);

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    start.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ dx: 0, dy: 0 });
  };
  const onPointerMove = (e) => {
    if (!start.current) return;
    setDrag({ dx: e.clientX - start.current.x, dy: e.clientY - start.current.y });
  };
  const onPointerUp = (e) => {
    if (!start.current) return;
    start.current = null;
    const frame = frameRef.current;
    const area = frame?.parentElement?.getBoundingClientRect();
    if (frame && area && area.width > 0) {
      const rect = frame.getBoundingClientRect();
      const cx = rect.left + rect.width / 2 - area.left;
      const cy = rect.top + rect.height / 2 - area.top;
      setCorner(`${cy < area.height / 2 ? 'top' : 'bottom'}-${cx < area.width / 2 ? 'left' : 'right'}`);
    }
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setDrag(null);
  };

  return (
    <div
      ref={frameRef}
      data-testid="pip"
      data-corner={corner}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      className={`absolute z-20 aspect-[3/4] w-24 cursor-grab touch-none select-none sm:aspect-video sm:w-40 md:w-52 ${CORNERS[corner]} ${drag ? 'cursor-grabbing' : ''}`}
      style={drag ? { transform: `translate(${drag.dx}px, ${drag.dy}px)` } : undefined}
    >
      {children}
      <div className="pointer-events-none absolute right-1 top-1 z-30 rounded-full bg-black/40 p-1 opacity-60">
        <Move className="h-3 w-3 text-white" aria-hidden="true" />
      </div>
    </div>
  );
}

/**
 * Call controls component
 */
function CallControls({
  isMuted,
  isVideoOff,
  onToggleMute,
  onToggleVideo,
  onEndCall,
  onScreenShare,
  isScreenSharing,
  canScreenShare,
  preference,
  onPreference,
}) {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const base = 'rounded-full p-3 text-white transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-white';
  return (
    <div
      className="absolute left-1/2 z-30 flex -translate-x-1/2 items-center gap-4"
      style={{ bottom: 'max(1.25rem, calc(env(safe-area-inset-bottom) + 0.75rem))' }}
    >
      <div className="relative flex items-center gap-2 rounded-full border border-white/10 bg-black/60 px-4 py-2.5 backdrop-blur-xl sm:gap-3 sm:px-6 sm:py-3">
        <button
          type="button"
          onClick={onToggleMute}
          className={`${base} ${isMuted ? 'bg-red-500 hover:bg-red-600' : 'bg-white/10 hover:bg-white/20'}`}
          title={isMuted ? 'Unmute' : 'Mute'}
          aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={Boolean(isMuted)}
        >
          {isMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
        </button>

        <button
          type="button"
          onClick={onToggleVideo}
          className={`${base} ${isVideoOff ? 'bg-red-500 hover:bg-red-600' : 'bg-white/10 hover:bg-white/20'}`}
          title={isVideoOff ? 'Turn on camera' : 'Turn off camera'}
          aria-label={isVideoOff ? 'Turn on camera' : 'Turn off camera'}
          aria-pressed={Boolean(isVideoOff)}
        >
          {isVideoOff ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}
        </button>

        {/* Hidden where the browser cannot capture the screen (e.g. mobile) */}
        {canScreenShare && (
          <button
            type="button"
            onClick={onScreenShare}
            className={`${base} ${isScreenSharing ? 'bg-blue-500 hover:bg-blue-600' : 'bg-white/10 hover:bg-white/20'}`}
            title={isScreenSharing ? 'Stop sharing' : 'Share screen'}
            aria-label={isScreenSharing ? 'Stop sharing screen' : 'Share screen'}
            aria-pressed={Boolean(isScreenSharing)}
          >
            {isScreenSharing ? <ScreenShareOff className="h-5 w-5" /> : <ScreenShare className="h-5 w-5" />}
          </button>
        )}

        <button
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setMenuOpen(false); } }}
          className={`${base} ${menuOpen ? 'bg-white/25' : 'bg-white/10 hover:bg-white/20'}`}
          title="Change layout"
          aria-label={`Layout: ${LAYOUT_LABELS[preference]}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <LayoutGrid className="h-5 w-5" />
        </button>

        {menuOpen && (
          <div
            role="menu"
            aria-label="Layout"
            className="absolute bottom-full left-1/2 mb-3 w-40 -translate-x-1/2 overflow-hidden rounded-xl border border-white/10 bg-black/80 py-1 shadow-2xl backdrop-blur-xl animate-in fade-in slide-in-from-bottom-2"
          >
            {PREFERENCES.map((value) => (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={preference === value}
                onClick={() => { onPreference(value); setMenuOpen(false); }}
                className="flex w-full items-center justify-between px-4 py-2 text-left text-sm text-white hover:bg-white/10 focus-visible:bg-white/15 focus-visible:outline-none"
              >
                {LAYOUT_LABELS[value]}
                {preference === value && <Check className="h-4 w-4" aria-hidden="true" />}
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          onClick={onEndCall}
          className={`${base} ml-2 bg-red-500 hover:bg-red-600 sm:ml-4`}
          title="Leave call"
          aria-label="Leave call"
        >
          <PhoneOff className="h-5 w-5" />
        </button>
      </div>
    </div>
  );
}

/**
 * Main video call modal component
 */
export default function VideoCallModal({
  isOpen,
  onClose,
  conversationName,
  localStream,
  remoteStreams,
  isMuted,
  isVideoOff,
  onToggleMute,
  onToggleVideo,
  onEndCall,
  participants,
  callState,
  isScreenSharing = false,
  screenStream = null,
  screenSharingSince = null,
  canScreenShare = false,
  onToggleScreenShare,
  localUserId = null,
  lastLeft = null,
  getAudioLevels,
}) {
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [preference, setPreference] = React.useState('auto');
  const [pin, setPin] = React.useState(null); // { id, at }
  const modalRef = React.useRef(null);
  const areaRef = React.useRef(null);
  const [pool] = React.useState(() => new VideoPool());
  const viewport = useViewport();
  const area = useElementSize(areaRef);

  const localId = localUserId || 'local';

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await modalRef.current?.requestFullscreen?.();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.warn('Fullscreen unavailable:', err?.message || err);
    }
  };

  React.useEffect(() => {
    const handleFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  // Close on escape
  React.useEffect(() => {
    const handleEscape = (e) => {
      if (e.key === 'Escape' && !document.fullscreenElement) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  React.useEffect(() => () => pool.clear(), [pool]);

  // ---- Tiles: self, then everyone in remoteStreams, then people who joined but have no media yet.
  const tiles = React.useMemo(() => {
    const safeRemote = remoteStreams || {};
    const list = [];
    const seen = new Set();
    Object.entries(safeRemote).forEach(([peerId, entry]) => {
      const id = entry.userId || peerId;
      if (seen.has(id)) return;
      seen.add(id);
      const media = remoteMediaState(participants, peerId, entry);
      const participant = participants?.find((p) => p.user_id === id);
      list.push({
        id,
        name: participant?.username || entry.username || 'Participant',
        stream: entry.stream,
        isLocal: false,
        micMuted: media.isMuted,
        camOff: media.isVideoOff,
        isScreenSharing: media.isScreenSharing,
        screenSharingSince: participant?.screenSharingSince ?? null,
        connection: callState === 'reconnecting' ? 'disconnected' : entry.connectionState,
        streamKey: peerId,
      });
    });
    // Joined, but no stream yet (still negotiating, or audio-only): show a placeholder tile. A
    // stream we cannot attribute to anyone yet is assumed to be theirs, so skip these then.
    const hasUnattributed = Object.entries(safeRemote).some(
      ([peerId, entry]) => !participants?.some((p) => p.user_id === (entry.userId || peerId)),
    );
    if (!hasUnattributed) {
      (participants || []).forEach((p) => {
        if (p.user_id === localUserId || seen.has(p.user_id)) return;
        seen.add(p.user_id);
        list.push({
          id: p.user_id,
          name: p.username || 'Participant',
          stream: null,
          isLocal: false,
          micMuted: Boolean(p.isMuted),
          camOff: true,
          isScreenSharing: false,
          screenSharingSince: null,
          connection: undefined,
          streamKey: null,
        });
      });
    }
    const sharing = Boolean(isScreenSharing);
    list.unshift({
      id: localId,
      name: 'You',
      stream: sharing && screenStream ? screenStream : localStream,
      isLocal: true,
      micMuted: Boolean(isMuted),
      camOff: Boolean(isVideoOff) && !sharing,
      isScreenSharing: sharing,
      screenSharingSince: sharing ? (screenSharingSince ?? 0) : null,
      connection: undefined,
      streamKey: LOCAL_LEVEL_KEY,
    });
    return list;
  }, [remoteStreams, participants, callState, localUserId, localId, localStream, screenStream, screenSharingSince, isScreenSharing, isMuted, isVideoOff]);

  const tileById = React.useMemo(() => new Map(tiles.map((t) => [t.id, t])), [tiles]);
  const remoteTiles = tiles.filter((t) => !t.isLocal);
  const tileKeys = tiles.map((t) => `tile:${t.id}`).join('|');
  React.useEffect(() => {
    pool.prune(tileKeys ? tileKeys.split('|') : []);
  }, [pool, tileKeys]);

  // The pin goes away with its tile (adjusting state during render, not in an effect).
  if (pin && !tileById.has(pin.id)) setPin(null);

  // ---- Active speaker: audio levels are keyed by remoteStreams key; tiles by participant id.
  const idByStreamKey = React.useRef({});
  React.useEffect(() => {
    idByStreamKey.current = Object.fromEntries(tiles.filter((t) => t.streamKey).map((t) => [t.streamKey, t.id]));
  });
  const readLevels = React.useCallback(async () => {
    const raw = (await getAudioLevels?.()) || {};
    const levels = {};
    Object.entries(raw).forEach(([key, level]) => {
      const id = key === LOCAL_LEVEL_KEY ? localId : idByStreamKey.current[key];
      if (id) levels[id] = Math.max(levels[id] || 0, level);
    });
    return levels;
  }, [getAudioLevels, localId]);
  const { speakingIds, activeSpeakerId } = useActiveSpeaker(readLevels, {
    enabled: Boolean(isOpen && getAudioLevels),
    excludeFromActive: localId,
  });

  const screenSharerId = latestSharerId(tiles.map((t) => ({
    id: t.id,
    isScreenSharing: t.isScreenSharing,
    screenSharingSince: t.screenSharingSince,
  })));

  const layout = selectCallLayout({
    participants: tiles.map((t) => ({
      id: t.id,
      isScreenSharing: t.isScreenSharing,
      screenSharingSince: t.screenSharingSince,
    })),
    localId,
    screenSharerId,
    pinnedId: pin?.id ?? null,
    pinnedAt: pin?.at ?? null,
    activeSpeakerId,
    viewport,
    preference,
  });

  const togglePin = React.useCallback((id) => {
    setPin((current) => (current?.id === id ? null : { id, at: Date.now() }));
    // Pinning only makes sense outside the plain grid.
    setPreference((current) => (current === 'grid' ? 'auto' : current));
  }, []);

  if (!isOpen) return null;

  const hasRemoteParticipants = remoteTiles.length > 0;
  const waiting = !hasRemoteParticipants && !isScreenSharing;
  const leftName = !hasRemoteParticipants && lastLeft ? (lastLeft.username || 'Participant') : null;

  const renderTile = (id, variant, extra = {}) => {
    const tile = tileById.get(id);
    if (!tile) return null;
    const isStagePresenter = variant === 'stage' && tile.isScreenSharing;
    return (
      <CallTile
        key={id}
        tileKey={`tile:${id}`}
        name={tile.name}
        stream={tile.stream}
        isLocal={tile.isLocal}
        micMuted={tile.micMuted}
        camOff={tile.camOff}
        isScreen={tile.isScreenSharing}
        isSpeaking={speakingIds.has(id)}
        isPinned={pin?.id === id}
        connection={tile.connection}
        variant={variant}
        presenterLabel={isStagePresenter ? (tile.isLocal ? 'You are presenting' : `${tile.name} is presenting`) : null}
        onStopPresenting={isStagePresenter && tile.isLocal ? onToggleScreenShare : undefined}
        onTogglePin={() => togglePin(id)}
        {...extra}
      />
    );
  };

  // Equal 16:9 tiles sized to fit the area (or scroll past nine).
  const renderGrid = () => {
    const { cols, rows, scroll } = layout.grid;
    let tileStyle = { width: `calc(${100 / cols}% - ${GRID_GAP}px)` };
    if (area.width > 0 && area.height > 0) {
      const byWidth = (area.width - GRID_GAP * (cols - 1)) / cols;
      const byHeight = scroll ? Infinity : ((area.height - GRID_GAP * (rows - 1)) / rows) * (16 / 9);
      tileStyle = { width: Math.floor(Math.min(byWidth, byHeight)) };
    }
    return (
      <div
        data-testid="grid-layout"
        className={`flex h-full w-full flex-wrap content-center justify-center overflow-x-hidden ${scroll ? 'content-start overflow-y-auto' : 'overflow-y-hidden'}`}
        style={{ gap: GRID_GAP }}
      >
        {layout.gridIds.map((id) => renderTile(id, 'grid', { className: 'aspect-video shrink-0', style: tileStyle }))}
      </div>
    );
  };

  const renderStageAndStrip = () => {
    const right = layout.stripPosition === 'right';
    return (
      <div data-testid={`${layout.mode}-layout`} className={`flex h-full w-full gap-3 ${right ? 'flex-row' : 'flex-col'}`}>
        <div className="relative min-h-0 min-w-0 flex-1" data-testid="stage">
          {renderTile(layout.stageId, 'stage', { className: 'h-full w-full' })}
        </div>
        {layout.stripIds.length > 0 && (
          <div
            role="list"
            aria-label="Participants"
            data-testid="filmstrip"
            data-position={layout.stripPosition}
            className={right
              ? 'flex w-36 shrink-0 flex-col gap-2 overflow-y-auto overflow-x-hidden lg:w-56'
              : 'flex h-24 shrink-0 snap-x gap-2 overflow-x-auto overflow-y-hidden'}
          >
            {layout.stripIds.map((id) => (
              <div key={id} role="listitem" className={right ? 'aspect-video w-full shrink-0' : 'h-full shrink-0 snap-start aspect-video'}>
                {renderTile(id, 'strip', { className: 'h-full w-full' })}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" />

      {/* Modal */}
      <div
        ref={modalRef}
        role="dialog"
        aria-label={`Call: ${conversationName}`}
        className="relative flex h-full w-full flex-col overflow-hidden bg-gradient-to-br from-neutral-900/95 to-black"
      >
        {/* Header */}
        <div
          className="absolute left-0 right-0 top-0 z-30 flex items-center justify-between bg-gradient-to-b from-black/60 to-transparent p-4"
          style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <h2 className="truncate text-lg font-semibold text-white">{conversationName}</h2>
            <span className="flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-2 py-1 text-sm text-white/70">
              <Users className="h-4 w-4" aria-hidden="true" />
              {participants?.length || (remoteTiles.length + 1)}
            </span>
            {(callState === 'connecting' || callState === 'ringing') && (
              <span className={`animate-pulse rounded-full px-2 py-1 text-sm ${
                callState === 'ringing'
                  ? 'bg-green-500/20 text-green-400'
                  : 'bg-yellow-500/20 text-yellow-400'
              }`}>
                {callState === 'ringing' ? 'Ringing...' : 'Connecting...'}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="rounded-full bg-white/10 p-2 text-white transition-all hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
            title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            aria-pressed={isFullscreen}
          >
            {isFullscreen ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
          </button>
        </div>

        {lastLeft && hasRemoteParticipants && <LeaveToast key={lastLeft.at} name={lastLeft.username} />}

        {/* Stage area: room for the header above and the control bar below */}
        <div
          className="flex-1 px-3"
          style={{
            paddingTop: 'calc(4.25rem + env(safe-area-inset-top))',
            paddingBottom: 'calc(7rem + env(safe-area-inset-bottom))',
          }}
        >
          <VideoPoolProvider value={pool}>
            <div ref={areaRef} className="relative h-full w-full">
              {waiting ? (
                <>
                  <WaitingScreen conversationName={conversationName} callState={callState} leftName={leftName} />
                  <PipFrame>{renderTile(localId, 'pip', { className: 'h-full w-full' })}</PipFrame>
                </>
              ) : layout.mode === 'grid' ? (
                renderGrid()
              ) : layout.mode === 'oneToOne' ? (
                <div data-testid="onetoone-layout" className="h-full w-full">
                  {renderTile(layout.stageId, 'stage', { className: 'h-full w-full' })}
                  <PipFrame>{renderTile(layout.pipId, 'pip', { className: 'h-full w-full' })}</PipFrame>
                </div>
              ) : (
                renderStageAndStrip()
              )}
            </div>
          </VideoPoolProvider>
        </div>

        {/* Controls */}
        <CallControls
          isMuted={isMuted}
          isVideoOff={isVideoOff}
          onToggleMute={onToggleMute}
          onToggleVideo={onToggleVideo}
          onEndCall={() => {
            onEndCall();
            onClose?.();
          }}
          onScreenShare={onToggleScreenShare}
          isScreenSharing={isScreenSharing}
          canScreenShare={canScreenShare && Boolean(onToggleScreenShare)}
          preference={preference}
          onPreference={setPreference}
        />
      </div>
    </div>
  );
}
