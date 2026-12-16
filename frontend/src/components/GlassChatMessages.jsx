import { useEffect, useRef, useState } from "react"
import { Check, CheckCheck, LockKeyhole, ShieldAlert } from "lucide-react"
import { MessageAttachment } from "./MessageAttachment"
import { MessageContextMenu } from "./MessageContextMenu"

function formatTime(date) {
  return new Date(date).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).toLowerCase()
}

function ReceiptStatus({ status, isOwn }) {
  if (!isOwn) return null

  switch (status) {
    case "read":
      return <CheckCheck className="w-4 h-4 ml-0.5 text-sky-400" />
    case "delivered":
      return <CheckCheck className="w-4 h-4 ml-0.5 opacity-70" />
    case "sent":
    default:
      return <Check className="w-4 h-4 ml-0.5 opacity-70" />
  }
}

function EncryptionStatus({ encrypted, verified }) {
  if (!encrypted) return null
  return verified ? (
    <LockKeyhole className="h-3 w-3" aria-label="End-to-end encrypted" />
  ) : (
    <ShieldAlert className="h-3 w-3 text-destructive" aria-label="Encrypted message verification failed" />
  )
}

export function GlassChatMessages({ messages = [], onMessageDeleted, onReply, showSenderNames = false }) {
  const messagesEndRef = useRef(null)
  const containerRef = useRef(null)
  const [contextMenu, setContextMenu] = useState({ isOpen: false, message: null, position: { x: 0, y: 0 } })

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages])

  const handleContextMenu = (event, message) => {
    event.preventDefault()
    setContextMenu({
      isOpen: true,
      message,
      position: { x: event.clientX, y: event.clientY },
    })
  }

  const closeContextMenu = () => {
    setContextMenu({ isOpen: false, message: null, position: { x: 0, y: 0 } })
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-y-auto p-4 space-y-1"
      style={{
        backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fillRule='evenodd'%3E%3Cg fill='%23ffffff' fillOpacity='0.03'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0h-2v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
      }}
    >
      {messages.map((message, index) => {
        const previousMessage = messages[index - 1]
        const sameSender = previousMessage?.sender?.id === message.sender?.id
        const timeDifference = previousMessage
          ? (new Date(message.timestamp).getTime() - new Date(previousMessage.timestamp).getTime()) / 60_000
          : 999
        const grouped = sameSender && timeDifference < 2

        return (
          <div
            key={message.id || message.clientMessageId}
            className={`flex ${message.isOwn ? "justify-end" : "justify-start"} ${!grouped ? "mt-3" : ""}`}
          >
            <div
              onContextMenu={(event) => handleContextMenu(event, message)}
              className={`relative max-w-[65%] cursor-pointer select-none ${
                message.isOwn
                  ? "bg-primary text-primary-foreground rounded-lg rounded-tr-sm"
                  : "bg-card text-card-foreground rounded-lg rounded-tl-sm"
              } hover:brightness-95 transition-all`}
            >
              {!grouped && (
                <div className={`absolute top-0 w-3 h-3 overflow-hidden ${message.isOwn ? "-right-1.5" : "-left-1.5"}`}>
                  <div className={`w-4 h-4 transform rotate-45 ${message.isOwn ? "bg-primary -translate-x-2" : "bg-card translate-x-2"}`} />
                </div>
              )}

              {showSenderNames && !message.isOwn && !grouped && (
                <div className="px-3 pt-1.5 text-xs font-medium text-primary truncate">{message.sender?.name}</div>
              )}

              {message.attachment && (
                <div className="px-3 pt-3">
                  <MessageAttachment
                    attachmentId={message.attachment.id}
                    mimeType={message.attachment.mime_type}
                    filename={message.attachment.filename}
                    sizeBytes={message.attachment.size_bytes}
                    encryptedMedia={message.attachment.encrypted_media}
                  />
                </div>
              )}

              {message.content && (
                <div className="px-3 py-1.5 text-sm">
                  <div className="flex items-end gap-2">
                    <span className="leading-relaxed whitespace-pre-wrap break-words">{message.content}</span>
                    <span className="flex items-center gap-0.5 text-[10px] opacity-70 flex-shrink-0 translate-y-0.5">
                      <EncryptionStatus encrypted={message.isEncrypted} verified={message.encryptionVerified} />
                      {formatTime(message.timestamp)}
                      <ReceiptStatus status={message.receiptStatus} isOwn={message.isOwn} />
                    </span>
                  </div>
                </div>
              )}

              {!message.content && message.attachment && (
                <div className="px-3 pb-2 text-[10px] opacity-70 flex items-center gap-0.5">
                  <EncryptionStatus encrypted={message.isEncrypted} verified={message.encryptionVerified} />
                  {formatTime(message.timestamp)}
                  <ReceiptStatus status={message.receiptStatus} isOwn={message.isOwn} />
                </div>
              )}
            </div>
          </div>
        )
      })}
      <div ref={messagesEndRef} />

      <MessageContextMenu
        isOpen={contextMenu.isOpen}
        message={contextMenu.message}
        position={contextMenu.position}
        onClose={closeContextMenu}
        onDelete={(message) => onMessageDeleted?.(message)}
        onReply={(message) => onReply?.(message)}
      />
    </div>
  )
}
