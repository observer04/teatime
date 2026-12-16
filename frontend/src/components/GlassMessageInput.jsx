import { useEffect, useRef, useState } from "react"
import { LockKeyhole, Mic, Send, Smile, Square } from "lucide-react"
import { FileUploadButton, ImageUploadButton } from "./FileUploadButton"
import { AttachmentList } from "./AttachmentPreview"
import { UploadService } from "../services/upload"

const QUICK_EMOJIS = ["😀", "😂", "😍", "🥰", "😎", "😭", "👍", "🙏", "🔥", "❤️", "🎉", "☕"]
const MAX_ATTACHMENTS = 10

export function GlassMessageInput({
  onSend,
  conversationId,
  disabled = false,
  prepareAttachment = null,
  encrypted = false,
  disabledReason = '',
}) {
  const [message, setMessage] = useState("")
  const [isFocused, setIsFocused] = useState(false)
  const [attachments, setAttachments] = useState([])
  const [uploadProgress, setUploadProgress] = useState({})
  const [isUploading, setIsUploading] = useState(false)
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const [isRecording, setIsRecording] = useState(false)
  const textareaRef = useRef(null)
  const recorderRef = useRef(null)
  const recordingStreamRef = useRef(null)
  const recordingChunksRef = useRef([])

  const resetComposer = () => {
    setMessage("")
    setAttachments([])
    setUploadProgress({})
    setShowEmojiPicker(false)
    if (textareaRef.current) textareaRef.current.style.height = "auto"
  }

  const handleSend = async () => {
    const trimmedMessage = message.trim()
    if ((!trimmedMessage && attachments.length === 0) || disabled || isUploading || isRecording) return

    try {
      setIsUploading(attachments.length > 0)

      const uploadedAttachments = await Promise.all(
        attachments.map(async (file, index) => {
          const prepared = prepareAttachment
            ? await prepareAttachment(file)
            : { file, descriptor: null }
          const result = await UploadService.uploadFile(
            conversationId,
            prepared.file,
            (progress) => setUploadProgress((previous) => ({ ...previous, [index]: progress })),
          )
          return {
            attachmentId: result.attachmentId,
            encryptedDescriptor: prepared.descriptor || null,
          }
        }),
      )

      if (uploadedAttachments.length === 0) {
        await onSend(trimmedMessage, null, null)
      } else {
        // The current backend stores one attachment per message. Every selected
        // file therefore becomes one message; the first carries the caption.
        for (let index = 0; index < uploadedAttachments.length; index += 1) {
          const uploaded = uploadedAttachments[index]
          await onSend(
            index === 0 ? trimmedMessage : "",
            uploaded.attachmentId,
            uploaded.encryptedDescriptor,
          )
        }
      }

      resetComposer()
    } catch (error) {
      // Keep the draft and selected files intact so the user can retry.
      console.error("Failed to send message:", error)
      alert(error.message || "Failed to send message")
    } finally {
      setIsUploading(false)
    }
  }

  const stopRecording = () => {
    const recorder = recorderRef.current
    if (recorder && recorder.state !== "inactive") recorder.stop()
  }

  const startRecording = async () => {
    if (disabled || isUploading) return
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
      alert("Voice notes are not supported by this browser")
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream)
      recordingStreamRef.current = stream
      recorderRef.current = recorder
      recordingChunksRef.current = []

      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data)
      })

      recorder.addEventListener("stop", () => {
        const mimeType = recorder.mimeType || recordingChunksRef.current[0]?.type || "audio/webm"
        const extension = mimeType.includes("ogg") ? "ogg" : "webm"
        const blob = new Blob(recordingChunksRef.current, { type: mimeType })

        if (blob.size > 0) {
          const voiceNote = new File([blob], `voice-note-${Date.now()}.${extension}`, { type: mimeType })
          setAttachments((previous) => [...previous, voiceNote].slice(0, MAX_ATTACHMENTS))
        }

        stream.getTracks().forEach((track) => track.stop())
        recordingChunksRef.current = []
        recorderRef.current = null
        recordingStreamRef.current = null
        setIsRecording(false)
      })

      recorder.start()
      setIsRecording(true)
      setShowEmojiPicker(false)
    } catch (error) {
      console.error("Unable to start voice recording:", error)
      alert("Microphone access is required to record a voice note")
    }
  }

  const handlePrimaryAction = () => {
    if (isRecording) {
      stopRecording()
    } else if (message.trim() || attachments.length > 0) {
      void handleSend()
    } else {
      void startRecording()
    }
  }

  const handleKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      void handleSend()
    }
  }

  const handleFileSelect = (files) => {
    const remainingSlots = Math.max(0, MAX_ATTACHMENTS - attachments.length)
    const validFiles = []

    for (const file of files.slice(0, remainingSlots)) {
      const validation = UploadService.validateFile(file, undefined, { encrypted: Boolean(prepareAttachment) })
      if (validation.valid) validFiles.push(file)
      else alert(`${file.name}: ${validation.error}`)
    }

    if (files.length > remainingSlots) {
      alert(`You can attach up to ${MAX_ATTACHMENTS} files at once`)
    }

    if (validFiles.length > 0) {
      setAttachments((previous) => [...previous, ...validFiles])
    }
  }

  const handleRemoveAttachment = (index) => {
    setAttachments((previous) => previous.filter((_, currentIndex) => currentIndex !== index))
    setUploadProgress((previous) => {
      const next = { ...previous }
      delete next[index]
      return next
    })
  }

  const addEmoji = (emoji) => {
    setMessage((previous) => `${previous}${emoji}`)
    textareaRef.current?.focus()
  }

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto"
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`
    }
  }, [message])

  useEffect(() => () => {
    const recorder = recorderRef.current
    if (recorder && recorder.state !== "inactive") recorder.stop()
    recordingStreamRef.current?.getTracks().forEach((track) => track.stop())
  }, [])

  const hasContent = Boolean(message.trim() || attachments.length > 0)

  return (
    <>
      <AttachmentList
        attachments={attachments}
        onRemove={handleRemoveAttachment}
        uploadProgress={uploadProgress}
      />

      <div className="relative px-4 py-3 border-t border-border bg-card">
        {showEmojiPicker && (
          <div className="absolute bottom-full left-16 mb-2 grid grid-cols-6 gap-1 rounded-xl border border-border bg-popover p-2 shadow-xl">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="rounded-lg p-2 text-xl hover:bg-secondary"
                onClick={() => addEmoji(emoji)}
                aria-label={`Add ${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        {encrypted && (
          <div className="mb-2 flex items-center justify-center gap-1 text-[11px] text-muted-foreground">
            <LockKeyhole className="h-3 w-3" />
            Messages and attachments are encrypted before leaving this device
          </div>
        )}

        {disabled && disabledReason && (
          <div className="mb-2 text-center text-[11px] text-muted-foreground">
            {disabledReason}
          </div>
        )}

        <div
          className={`flex items-end gap-2 p-2 rounded-2xl bg-secondary transition-all ${
            isFocused ? "ring-1 ring-primary" : ""
          }`}
        >
          <div className="flex items-center gap-1 flex-shrink-0">
            <FileUploadButton onFileSelect={handleFileSelect} />
            <ImageUploadButton onFileSelect={handleFileSelect} />
            <button
              onClick={() => setShowEmojiPicker((open) => !open)}
              className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-card transition-colors"
              aria-label="Add emoji"
              aria-expanded={showEmojiPicker}
              type="button"
            >
              <Smile className="w-5 h-5" />
            </button>
          </div>

          {isRecording ? (
            <div className="flex flex-1 items-center gap-2 py-2 text-sm text-destructive">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
              Recording voice note…
            </div>
          ) : (
            <textarea
              ref={textareaRef}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={handleKeyDown}
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              placeholder="Type a message"
              disabled={disabled || isUploading}
              rows={1}
              className="flex-1 bg-transparent resize-none outline-none text-sm text-foreground placeholder:text-muted-foreground max-h-32 py-2"
              style={{ minHeight: "24px" }}
            />
          )}

          <button
            onClick={handlePrimaryAction}
            disabled={disabled || isUploading}
            className={`p-2 rounded-lg flex-shrink-0 transition-all ${
              hasContent || isRecording
                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                : "text-muted-foreground hover:bg-card"
            }`}
            aria-label={isRecording ? "Stop recording" : hasContent ? "Send message" : "Record voice message"}
            type="button"
          >
            {isRecording ? (
              <Square className="w-5 h-5 fill-current" />
            ) : hasContent ? (
              <Send className="w-5 h-5" />
            ) : (
              <Mic className="w-5 h-5" />
            )}
          </button>
        </div>
      </div>
    </>
  )
}
