import React from 'react';
import { Mic, MicOff, Pin, PinOff, ScreenShare, Loader2 } from 'lucide-react';
import { initialsOf } from './names';
import { videoTrackOff, watchTrack } from './trackState';

const VideoPoolContext = React.createContext(null);
export const VideoPoolProvider = VideoPoolContext.Provider;

const GRADIENTS = [
  'from-blue-500 to-purple-600',
  'from-emerald-500 to-teal-600',
  'from-rose-500 to-orange-500',
  'from-indigo-500 to-sky-500',
  'from-fuchsia-500 to-violet-600',
  'from-amber-500 to-rose-500',
];

function hash(text) {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Avatar / initials on a gradient: what a tile shows while there is no video (never a black box). */
export function AvatarPlaceholder({ name, size = 'lg' }) {
  const gradient = GRADIENTS[hash(String(name || '?')) % GRADIENTS.length];
  const sizes = {
    lg: 'h-20 w-20 text-3xl sm:h-24 sm:w-24 sm:text-4xl',
    md: 'h-12 w-12 text-lg',
    sm: 'h-9 w-9 text-sm',
  };
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-neutral-900 bg-gradient-to-br from-blue-500/20 to-purple-500/20">
      <div className={`flex items-center justify-center rounded-full bg-gradient-to-br ${gradient} font-bold text-white shadow-2xl ${sizes[size]}`}>
        {initialsOf(name)}
      </div>
    </div>
  );
}

/**
 * Whether the stream's video is off, live-updating as its video tracks mute, unmute or end.
 * Remote tracks are added to a stream without an "addtrack" event, so the subscription is keyed
 * on the current set of video track ids; the parent re-renders when a new track arrives.
 */
function useVideoTrackOff(stream, enabled) {
  const videoIds = enabled ? (stream?.getVideoTracks?.() ?? []).map((t) => t.id ?? '').join('|') : '';
  const subscribe = React.useCallback((notify) => {
    if (!enabled || typeof stream?.addEventListener !== 'function') return () => {};
    const cleanups = [];
    stream.getVideoTracks().forEach((track) => cleanups.push(watchTrack(track, notify)));
    stream.addEventListener('addtrack', notify);
    stream.addEventListener('removetrack', notify);
    cleanups.push(() => {
      stream.removeEventListener('addtrack', notify);
      stream.removeEventListener('removetrack', notify);
    });
    return () => cleanups.forEach((fn) => fn());
    // videoIds re-subscribes when the set of video tracks changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, enabled, videoIds]);
  const off = React.useSyncExternalStore(subscribe, () => videoTrackOff(stream));
  return enabled ? off : false;
}

/** A camera feed that has produced no new frame for this long is treated as frozen (sender gone or stalled). */
export const FROZEN_MS = 3000;

/**
 * True while the tile's <video> has stopped receiving frames, so a participant whose media died
 * shows the avatar instead of their last frame. Uses requestVideoFrameCallback where available.
 */
function useFrozenVideo(pool, tileKey, enabled, stream) {
  const [frozen, setFrozen] = React.useState(false);
  React.useEffect(() => {
    const el = enabled && stream ? pool?.elements.get(tileKey) : null;
    if (!el || typeof el.requestVideoFrameCallback !== 'function') return undefined;
    let last = performance.now();
    let stopped = false;
    let handle = 0;
    const onFrame = () => {
      last = performance.now();
      setFrozen(false);
      if (!stopped) handle = el.requestVideoFrameCallback(onFrame);
    };
    handle = el.requestVideoFrameCallback(onFrame);
    const timer = setInterval(() => {
      if (performance.now() - last > FROZEN_MS) setFrozen(true);
    }, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
      el.cancelVideoFrameCallback?.(handle);
      setFrozen(false);
    };
  }, [pool, tileKey, enabled, stream]);
  return frozen;
}

/**
 * One participant. The <video> comes from the VideoPool so moving the tile between layouts keeps
 * it playing. variant: 'stage' | 'strip' | 'grid' | 'pip' (sets the chrome density).
 */
export default function CallTile({
  tileKey,
  name,
  stream,
  isLocal = false,
  micMuted = false,
  camOff = false,
  isScreen = false,
  isSpeaking = false,
  isPinned = false,
  connection,
  variant = 'grid',
  presenterLabel = null,
  onTogglePin,
  onStopPresenting,
  className = '',
  style,
  children,
}) {
  const pool = React.useContext(VideoPoolContext);
  const slotRef = React.useRef(null);
  const reconnecting = Boolean(connection) && connection !== 'connected' && connection !== 'new';
  const compact = variant === 'strip' || variant === 'pip';
  // A shared screen is letterboxed and never mirrored; the self-view camera is mirrored.
  const fit = isScreen ? 'contain' : 'cover';
  const mirror = isLocal && !isScreen;
  // A remote video track that is muted or gone means the camera is off: show the avatar, not a frozen frame.
  const trackOff = useVideoTrackOff(stream, !isLocal);
  // A shared screen legitimately sends few frames, so it is never judged frozen.
  const frozen = useFrozenVideo(pool, tileKey, !isLocal && !isScreen, stream);
  const showPlaceholder = (camOff || trackOff || frozen) && !isScreen;

  React.useLayoutEffect(() => {
    if (!pool || !slotRef.current) return undefined;
    const slot = slotRef.current;
    const el = pool.get(tileKey, { muted: isLocal });
    pool.mount(el, slot);
    return () => pool.unmount(el, slot);
  }, [pool, tileKey, isLocal]);

  React.useLayoutEffect(() => {
    pool?.attach(tileKey, stream);
  }, [pool, tileKey, stream]);

  React.useLayoutEffect(() => {
    pool?.style(tileKey, { fit, mirror, hidden: false });
  }, [pool, tileKey, fit, mirror]);

  const label = [
    name,
    micMuted && 'microphone off',
    showPlaceholder && 'camera off',
    isScreen && 'presenting',
    isSpeaking && 'speaking',
  ].filter(Boolean).join(', ');

  const pinLabel = isPinned ? `Unpin ${name}` : `Pin ${name}`;

  return (
    <div
      role="group"
      aria-label={label}
      data-tile={tileKey}
      data-speaking={isSpeaking ? 'true' : 'false'}
      onClick={onTogglePin}
      style={style}
      className={`group relative isolate overflow-hidden rounded-xl ${isScreen ? 'bg-black' : 'bg-neutral-900/80'} border border-white/10 transition-[box-shadow,opacity,transform] duration-300 animate-in fade-in zoom-in-95 ${
        onTogglePin ? 'cursor-pointer' : ''
      } ${
        isSpeaking
          ? 'shadow-[0_0_0_2px_rgba(52,211,153,0.9),0_0_22px_rgba(52,211,153,0.55)]'
          : 'shadow-lg shadow-black/30'
      } ${className}`}
    >
      <div ref={slotRef} className="absolute inset-0" />

      {showPlaceholder && (
        <div data-testid="camera-off" className="animate-in fade-in duration-300">
          <AvatarPlaceholder name={name} size={variant === 'stage' || variant === 'grid' ? 'lg' : variant === 'strip' ? 'sm' : 'md'} />
        </div>
      )}

      {reconnecting && (
        <div
          role="status"
          data-testid="reconnecting"
          className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-black/45 text-xs font-medium text-white/90 backdrop-blur-[2px]"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {!compact && (connection === 'connecting' ? 'Connecting' : 'Reconnecting')}
        </div>
      )}

      {presenterLabel && (
        <div className="absolute left-1/2 top-3 z-10 flex max-w-[90%] -translate-x-1/2 items-center gap-3 rounded-full border border-white/10 bg-blue-600/80 py-1.5 pl-4 pr-2 text-sm font-medium text-white backdrop-blur-md">
          <ScreenShare className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{presenterLabel}</span>
          {onStopPresenting && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onStopPresenting(); }}
              aria-label="Stop presenting"
              className="rounded-full bg-red-500 px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
            >
              Stop presenting
            </button>
          )}
        </div>
      )}

      {isScreen && !presenterLabel && (
        <span className="absolute right-2 top-2 z-10 flex items-center gap-1 rounded-full bg-blue-600/80 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
          <ScreenShare className="h-3 w-3" aria-hidden="true" />
          {!compact && 'Presenting'}
        </span>
      )}

      <div className="absolute bottom-2 left-2 z-10 flex max-w-[85%] items-center gap-1.5">
        <span className={`truncate rounded-full bg-black/55 backdrop-blur-sm text-white ${compact ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-sm'} font-medium`}>
          {name}
        </span>
        {micMuted ? (
          <span role="img" aria-label="Microphone off" className="rounded-full bg-red-500/85 p-1">
            <MicOff className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </span>
        ) : isSpeaking ? (
          <span role="img" aria-label="Speaking" className="rounded-full bg-emerald-500/85 p-1">
            <Mic className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </span>
        ) : null}
      </div>

      {onTogglePin && variant !== 'pip' && (
        <button
          type="button"
          aria-label={pinLabel}
          aria-pressed={isPinned}
          title={pinLabel}
          onClick={(e) => { e.stopPropagation(); onTogglePin(); }}
          className={`absolute right-2 top-2 z-20 rounded-full bg-black/60 p-1.5 text-white backdrop-blur-sm transition-opacity hover:bg-black/80 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 ${
            isPinned ? 'opacity-100' : 'opacity-0'
          } ${isScreen && !presenterLabel ? 'top-9' : ''}`}
        >
          {isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
        </button>
      )}

      {children}
    </div>
  );
}
