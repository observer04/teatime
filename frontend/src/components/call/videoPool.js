/**
 * One long-lived <video> element per tile key. Tiles move between the stage, the filmstrip, the
 * grid and the picture-in-picture, which are different places in the React tree; if each
 * placement made its own element the video would blank and restart on every re-layout.
 * Instead the element lives here, is re-parented into whichever slot currently shows the tile,
 * and only gets a new srcObject when the stream really changes.
 */
export class VideoPool {
  constructor() {
    this.elements = new Map();
  }

  get(key, { muted = false } = {}) {
    let el = this.elements.get(key);
    if (!el) {
      el = document.createElement('video');
      el.autoplay = true;
      el.playsInline = true;
      el.setAttribute('playsinline', '');
      el.className = 'absolute inset-0 h-full w-full transition-opacity duration-300';
      el.dataset.tileVideo = key;
      this.elements.set(key, el);
    }
    // Property and attribute: React-free elements need both for autoplay policies and tests.
    el.muted = muted;
    if (muted) el.setAttribute('muted', '');
    else el.removeAttribute('muted');
    return el;
  }

  /** Put `el` into `slot` and make sure it is playing (re-parenting pauses some browsers). */
  mount(el, slot) {
    if (el.parentNode !== slot) slot.appendChild(el);
    this.play(el);
  }

  unmount(el, slot) {
    if (el.parentNode === slot) slot.removeChild(el);
  }

  attach(key, stream) {
    const el = this.elements.get(key);
    if (!el) return;
    if (el.srcObject !== (stream || null)) el.srcObject = stream || null;
    if (stream) this.play(el);
  }

  /** Visual treatment: object-fit, mirroring, and hiding (kept playing so audio continues). */
  style(key, { fit, mirror, hidden }) {
    const el = this.elements.get(key);
    if (!el) return;
    el.style.objectFit = fit;
    el.style.transform = mirror ? 'scaleX(-1)' : '';
    el.style.opacity = hidden ? '0' : '1';
  }

  play(el) {
    const result = el.play?.();
    if (result && typeof result.catch === 'function') {
      result.catch((err) => {
        if (err?.name !== 'AbortError') console.warn('Video playback blocked:', err?.message || err);
      });
    }
  }

  /** Release elements of tiles that no longer exist. */
  prune(activeKeys) {
    const keep = new Set(activeKeys);
    for (const [key, el] of this.elements) {
      if (keep.has(key)) continue;
      el.srcObject = null;
      el.remove();
      this.elements.delete(key);
    }
  }

  clear() {
    this.prune([]);
  }
}
