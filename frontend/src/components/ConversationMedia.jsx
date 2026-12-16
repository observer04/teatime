import { useCallback, useEffect, useState } from "react"
import { ArrowLeft, Download, FileIcon, Image as ImageIcon, Link as LinkIcon, Loader2, Music, Play, X } from "lucide-react"
import e2ee from "../services/e2ee"
import { UploadService } from "../services/upload"

// Resolved attachment sources are cached for the session so reopening the panel doesn't
// re-download (and, for E2EE DMs, re-decrypt) the same files.
const sourceCache = new Map()

function formatFileSize(bytes) {
  if (!bytes) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(value) {
  if (!value) return ""
  return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
}

function resolveSource(item) {
  const cached = sourceCache.get(item.attachmentId)
  if (cached) return cached

  const promise = (async () => {
    const data = await UploadService.getAttachmentUrl(item.attachmentId)
    if (!item.encryptedMedia) return { url: data.download_url, blob: null }
    const response = await fetch(data.download_url)
    if (!response.ok) throw new Error(`Download failed with status ${response.status}`)
    const plaintext = await e2ee.decryptAttachment(await response.blob(), item.encryptedMedia)
    return { url: URL.createObjectURL(plaintext), blob: plaintext }
  })()

  sourceCache.set(item.attachmentId, promise)
  promise.catch(() => sourceCache.delete(item.attachmentId))
  return promise
}

async function downloadItem(item) {
  const source = await resolveSource(item)
  const blob = source.blob || await (await fetch(source.url)).blob()
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = objectUrl
  link.download = item.filename || "download"
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

/** Square thumbnail for an image or video attachment; loads its source on mount. */
export function AttachmentThumb({ item, className = "", onClick }) {
  const [state, setState] = useState({ url: null, error: false })
  const isImage = item.kind === "image"

  useEffect(() => {
    let cancelled = false
    if (!isImage) return undefined
    resolveSource(item)
      .then((source) => {
        if (!cancelled) setState({ url: source.url, error: false })
      })
      .catch(() => {
        if (!cancelled) setState({ url: null, error: true })
      })
    return () => {
      cancelled = true
    }
  }, [item, isImage])

  return (
    <button
      type="button"
      onClick={() => onClick?.(item)}
      aria-label={`Open ${item.filename}`}
      className={`relative block w-full aspect-square overflow-hidden rounded-lg bg-secondary hover:brightness-110 transition ${className}`}
    >
      {isImage && state.url && (
        <img src={state.url} alt={item.filename} className="h-full w-full object-cover" loading="lazy" />
      )}
      {isImage && !state.url && !state.error && (
        <span className="absolute inset-0 flex items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </span>
      )}
      {((isImage && state.error) || !isImage) && (
        <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">
          {isImage ? <ImageIcon className="h-6 w-6" /> : <Play className="h-6 w-6" />}
        </span>
      )}
      {!isImage && (
        <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[10px] text-white">Video</span>
      )}
    </button>
  )
}

function Lightbox({ item, onClose }) {
  const [source, setSource] = useState(null)
  const [error, setError] = useState("")

  useEffect(() => {
    let cancelled = false
    resolveSource(item)
      .then((resolved) => !cancelled && setSource(resolved))
      .catch((loadError) => !cancelled && setError(loadError.message || "Failed to load"))
    return () => {
      cancelled = true
    }
  }, [item])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener("keydown", onKeyDown, true)
    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/90 p-4"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="absolute right-4 top-4 flex gap-2">
        <button
          type="button"
          onClick={() => void downloadItem(item)}
          aria-label="Download"
          className="rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
        >
          <Download className="h-5 w-5" />
        </button>
        <button type="button" onClick={onClose} aria-label="Close preview" className="rounded-full bg-white/10 p-2 text-white hover:bg-white/20">
          <X className="h-5 w-5" />
        </button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!error && !source && <Loader2 className="h-8 w-8 animate-spin text-white" />}
      {source && item.kind === "image" && (
        <img src={source.url} alt={item.filename} className="max-h-full max-w-full rounded-lg object-contain" />
      )}
      {source && item.kind === "video" && (
        <video src={source.url} controls autoPlay className="max-h-full max-w-full rounded-lg" />
      )}
    </div>
  )
}

const TABS = [
  { id: "media", label: "Media" },
  { id: "docs", label: "Docs" },
  { id: "links", label: "Links" },
]

/** Full-pane gallery with Media / Docs / Links tabs. */
export function SharedContentView({ content, initialTab = "media", title, onBack }) {
  const [tab, setTab] = useState(initialTab)
  const [preview, setPreview] = useState(null)
  const closePreview = useCallback(() => setPreview(null), [])

  const counts = { media: content.media.length, docs: content.docs.length, links: content.links.length }

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex items-center gap-3 border-b border-border bg-card px-4 py-3">
        <button type="button" onClick={onBack} aria-label="Back" className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h2 className="truncate text-base font-medium text-foreground">{title}</h2>
      </div>

      <div role="tablist" aria-label="Shared content" className="flex border-b border-border bg-card">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex-1 border-b-2 py-3 text-sm font-medium transition-colors ${
              tab === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {label} <span className="text-xs opacity-70">{counts[id]}</span>
          </button>
        ))}
      </div>

      <div role="tabpanel" className="flex-1 overflow-y-auto p-3">
        {tab === "media" && (
          counts.media === 0 ? (
            <EmptyState text="No photos or videos shared yet" />
          ) : (
            <div className="grid grid-cols-3 gap-1.5">
              {content.media.map((item) => (
                <AttachmentThumb key={item.key} item={item} onClick={setPreview} />
              ))}
            </div>
          )
        )}

        {tab === "docs" && (
          counts.docs === 0 ? (
            <EmptyState text="No documents shared yet" />
          ) : (
            <ul className="space-y-1.5">
              {content.docs.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() => void downloadItem(item)}
                    className="flex w-full items-center gap-3 rounded-xl bg-card px-3 py-2.5 text-left hover:bg-secondary transition-colors"
                  >
                    {item.kind === "audio" ? <Music className="h-8 w-8 text-muted-foreground" /> : <FileIcon className="h-8 w-8 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">{item.filename}</span>
                      <span className="block text-xs text-muted-foreground">
                        {[formatFileSize(item.sizeBytes), formatDate(item.createdAt)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <Download className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                  </button>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === "links" && (
          counts.links === 0 ? (
            <EmptyState text="No links shared yet" />
          ) : (
            <ul className="space-y-1.5">
              {content.links.map((link) => (
                <li key={link.key}>
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-3 rounded-xl bg-card px-3 py-2.5 hover:bg-secondary transition-colors"
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground">
                      <LinkIcon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-primary">{link.url}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {[link.host, formatDate(link.createdAt)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )
        )}
      </div>

      {preview && <Lightbox item={preview} onClose={closePreview} />}
    </div>
  )
}

function EmptyState({ text }) {
  return <p className="py-16 text-center text-sm text-muted-foreground">{text}</p>
}
