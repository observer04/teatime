import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, Eye, FileIcon, Image as ImageIcon, Loader2, LockKeyhole, Music, Play } from 'lucide-react'
import e2ee from '../services/e2ee'
import { UploadService } from '../services/upload'

function formatFileSize(bytes) {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function downloadBlob(blob, filename) {
  const objectURL = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectURL
  link.download = filename || 'download'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(objectURL)
}

export function MessageAttachment({
  attachmentId,
  mimeType,
  filename,
  sizeBytes,
  encryptedMedia = null,
}) {
  const [resolvedUrl, setResolvedUrl] = useState(null)
  const [resolvedBlob, setResolvedBlob] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [imageLoaded, setImageLoaded] = useState(false)
  const objectUrlRef = useRef(null)

  const isImage = mimeType?.startsWith('image/')
  const isVideo = mimeType?.startsWith('video/')
  const isAudio = mimeType?.startsWith('audio/')
  const isEncrypted = Boolean(encryptedMedia)

  const clearObjectURL = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current)
      objectUrlRef.current = null
    }
  }, [])

  useEffect(() => () => clearObjectURL(), [clearObjectURL])

  useEffect(() => {
    clearObjectURL()
    setResolvedUrl(null)
    setResolvedBlob(null)
    setError(null)
    setImageLoaded(false)
  }, [attachmentId, encryptedMedia, clearObjectURL])

  const loadAttachment = useCallback(async () => {
    if (loading || resolvedUrl) return
    setLoading(true)
    setError(null)

    try {
      const data = await UploadService.getAttachmentUrl(attachmentId)
      if (!isEncrypted) {
        setResolvedUrl(data.download_url)
        return
      }

      const response = await fetch(data.download_url)
      if (!response.ok) {
        throw new Error(`Encrypted attachment download failed with status ${response.status}`)
      }
      const encryptedBlob = await response.blob()
      const plaintextBlob = await e2ee.decryptAttachment(encryptedBlob, encryptedMedia)
      clearObjectURL()
      const objectURL = URL.createObjectURL(plaintextBlob)
      objectUrlRef.current = objectURL
      setResolvedBlob(plaintextBlob)
      setResolvedUrl(objectURL)
    } catch (loadError) {
      console.error('Failed to load attachment:', loadError)
      setError(loadError.message || 'Failed to load attachment')
    } finally {
      setLoading(false)
    }
  }, [attachmentId, clearObjectURL, encryptedMedia, isEncrypted, loading, resolvedUrl])

  const handleDownload = useCallback(async () => {
    try {
      setLoading(true)
      if (resolvedBlob) {
        downloadBlob(resolvedBlob, filename)
        return
      }

      let sourceURL = resolvedUrl
      if (!sourceURL) {
        const data = await UploadService.getAttachmentUrl(attachmentId)
        sourceURL = data.download_url
      }
      const response = await fetch(sourceURL)
      if (!response.ok) throw new Error(`Download failed with status ${response.status}`)
      downloadBlob(await response.blob(), filename)
    } catch (downloadError) {
      console.error('Attachment download failed:', downloadError)
      setError(downloadError.message || 'Download failed')
    } finally {
      setLoading(false)
    }
  }, [attachmentId, filename, resolvedBlob, resolvedUrl])

  const encryptionBadge = isEncrypted ? (
    <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
      <LockKeyhole className="h-3 w-3" /> encrypted
    </span>
  ) : null

  if (isImage) {
    if (!resolvedUrl) {
      return (
        <button
          onClick={loadAttachment}
          disabled={loading}
          className="w-48 h-32 rounded-lg bg-secondary hover:bg-secondary/80 transition-colors flex flex-col items-center justify-center gap-2 cursor-pointer"
          type="button"
        >
          {loading ? (
            <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
          ) : (
            <>
              <div className="relative">
                <ImageIcon className="w-10 h-10 text-muted-foreground" />
                <Eye className="w-4 h-4 text-primary absolute -bottom-1 -right-1 bg-secondary rounded-full" />
              </div>
              <span className="text-xs text-muted-foreground">Click to load image</span>
              {encryptionBadge}
              {sizeBytes ? <span className="text-xs text-muted-foreground">{formatFileSize(sizeBytes)}</span> : null}
            </>
          )}
        </button>
      )
    }

    return (
      <div className="max-w-sm rounded-lg overflow-hidden bg-secondary my-1">
        {error ? (
          <div className="w-full h-48 flex flex-col items-center justify-center text-destructive p-4">
            <ImageIcon className="w-8 h-8 mb-2" />
            <p className="text-sm">{error}</p>
            <button onClick={loadAttachment} className="mt-2 text-xs underline" type="button">Retry</button>
          </div>
        ) : null}
        <div className="relative group cursor-pointer" onClick={handleDownload}>
          <img
            src={resolvedUrl}
            alt={filename || 'Image attachment'}
            className={`w-full h-auto transition-opacity ${imageLoaded ? 'opacity-100' : 'opacity-0'}`}
            onLoad={() => setImageLoaded(true)}
            loading="lazy"
          />
          {!imageLoaded ? (
            <div className="absolute inset-0 flex items-center justify-center bg-secondary">
              <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
            </div>
          ) : null}
          <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <Download className="w-6 h-6 text-white" />
          </div>
        </div>
      </div>
    )
  }

  if (isVideo) {
    if (!resolvedUrl) {
      return (
        <button
          onClick={loadAttachment}
          disabled={loading}
          className="w-48 h-32 rounded-lg bg-secondary hover:bg-secondary/80 transition-colors flex flex-col items-center justify-center gap-2 cursor-pointer"
          type="button"
        >
          {loading ? <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" /> : (
            <>
              <div className="w-12 h-12 rounded-full bg-primary/20 flex items-center justify-center">
                <Play className="w-6 h-6 text-primary ml-1" />
              </div>
              <span className="text-xs text-muted-foreground">Click to load video</span>
              {encryptionBadge}
              {sizeBytes ? <span className="text-xs text-muted-foreground">{formatFileSize(sizeBytes)}</span> : null}
            </>
          )}
        </button>
      )
    }

    return (
      <div className="max-w-sm rounded-lg overflow-hidden bg-secondary my-1">
        <video src={resolvedUrl} controls className="w-full h-auto" preload="metadata">
          Your browser does not support the video tag.
        </video>
      </div>
    )
  }

  if (isAudio) {
    if (!resolvedUrl) {
      return (
        <button
          onClick={loadAttachment}
          disabled={loading}
          className="flex items-center gap-3 px-4 py-3 rounded-lg bg-secondary hover:bg-secondary/80 transition-colors my-1 max-w-sm"
          type="button"
        >
          {loading ? <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" /> : (
            <>
              <Music className="w-8 h-8 text-muted-foreground" />
              <div className="text-left">
                <div className="text-sm truncate">{filename || 'Audio'}</div>
                <div className="text-xs text-muted-foreground">Click to play · {formatFileSize(sizeBytes)}</div>
                {encryptionBadge}
              </div>
            </>
          )}
        </button>
      )
    }

    return (
      <div className="max-w-sm rounded-lg bg-secondary p-3 my-1">
        <audio src={resolvedUrl} controls className="w-full">
          Your browser does not support the audio tag.
        </audio>
        {filename ? <div className="mt-2 text-xs text-muted-foreground truncate">{filename}</div> : null}
      </div>
    )
  }

  return (
    <button
      onClick={resolvedUrl ? handleDownload : loadAttachment}
      disabled={loading}
      className="flex items-center gap-3 px-4 py-3 rounded-lg bg-secondary hover:bg-secondary/80 transition-colors my-1 max-w-sm"
      type="button"
    >
      <div className="flex-shrink-0">
        {loading ? <Loader2 className="w-10 h-10 animate-spin text-muted-foreground" /> : <FileIcon className="w-10 h-10 text-muted-foreground" />}
      </div>
      <div className="flex-1 min-w-0 text-left">
        <div className="text-sm font-medium truncate">{filename || 'Attachment'}</div>
        {sizeBytes ? <div className="text-xs text-muted-foreground">{formatFileSize(sizeBytes)}</div> : null}
        {encryptionBadge}
        {error ? <div className="text-xs text-destructive mt-1">{error}</div> : null}
      </div>
      {!loading ? <Download className="w-5 h-5 text-muted-foreground flex-shrink-0" /> : null}
    </button>
  )
}
