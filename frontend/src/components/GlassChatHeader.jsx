import { useEffect, useRef, useState } from "react"
import { ArrowLeft, ChevronDown, LockKeyhole, MoreVertical, Phone, Search, ShieldAlert, Users, Video } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"

function CallDropdown({ isOpen, onClose, onVideoCall, onAudioCall, buttonRef }) {
  const dropdownRef = useRef(null)

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        dropdownRef.current
        && !dropdownRef.current.contains(event.target)
        && buttonRef?.current
        && !buttonRef.current.contains(event.target)
      ) {
        onClose()
      }
    }

    if (isOpen) document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [isOpen, onClose, buttonRef])

  if (!isOpen) return null

  return (
    <div
      ref={dropdownRef}
      className="absolute right-0 top-full mt-1 py-1 min-w-[160px] bg-popover border border-border rounded-lg shadow-lg z-50"
    >
      <button
        onClick={() => {
          onVideoCall()
          onClose()
        }}
        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-foreground hover:bg-secondary transition-colors"
        type="button"
      >
        <Video className="w-4 h-4 text-muted-foreground" />
        <span>Video call</span>
      </button>
      <button
        onClick={() => {
          onAudioCall()
          onClose()
        }}
        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-foreground hover:bg-secondary transition-colors"
        type="button"
      >
        <Phone className="w-4 h-4 text-muted-foreground" />
        <span>Audio call</span>
      </button>
    </div>
  )
}

export function GlassChatHeader({
  name,
  status: _status,
  avatar,
  isChannel,
  memberCount,
  onSearch,
  onBack,
  onMembersClick,
  onVideoCall,
  onAudioCall,
  encryptionInfo = null,
  onEncryptionInfo,
}) {
  const [showCallDropdown, setShowCallDropdown] = useState(false)
  const callDropdownButtonRef = useRef(null)

  const encryptionLabel = encryptionInfo?.error
    ? "encryption unavailable"
    : encryptionInfo?.enabled
      ? "end-to-end encrypted"
      : "setting up encryption"

  return (
    <header className="flex items-center justify-between px-4 py-2 border-b border-border bg-card">
      <div className="flex items-center gap-3 min-w-0">
        {onBack && (
          <button
            onClick={onBack}
            className="p-2 -ml-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
            aria-label="Back to chats"
            type="button"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
        )}

        <button
          onClick={isChannel ? onMembersClick : onEncryptionInfo}
          className="flex items-center gap-3 cursor-pointer hover:bg-secondary/50 rounded-lg p-1.5 -m-1.5 transition-colors text-left min-w-0"
          type="button"
        >
          <Avatar className="w-10 h-10 flex-shrink-0">
            <AvatarImage src={avatar || "/placeholder.svg"} alt={name} />
            <AvatarFallback className="bg-secondary text-secondary-foreground">
              {name?.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "U"}
            </AvatarFallback>
          </Avatar>

          <div className="min-w-0">
            <h2 className="font-medium text-foreground truncate">{name}</h2>
            {isChannel ? (
              <p className="text-xs text-muted-foreground">{memberCount || 0} members</p>
            ) : (
              <p className={`flex items-center gap-1 text-xs ${encryptionInfo?.error ? "text-destructive" : "text-muted-foreground"}`}>
                {encryptionInfo?.error ? <ShieldAlert className="h-3 w-3" /> : <LockKeyhole className="h-3 w-3" />}
                <span>{encryptionLabel}</span>
              </p>
            )}
          </div>
        </button>
      </div>

      <div className="flex items-center gap-1">
        {isChannel && (
          <button
            onClick={onMembersClick}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
            aria-label="View members"
            title="View members"
            type="button"
          >
            <Users className="w-5 h-5" />
          </button>
        )}

        <div className="relative flex items-center">
          <button
            onClick={onVideoCall}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
            aria-label="Video call"
            title="Start video call"
            type="button"
          >
            <Video className="w-5 h-5" />
          </button>

          <button
            ref={callDropdownButtonRef}
            onClick={() => setShowCallDropdown(!showCallDropdown)}
            className={`p-1 rounded-lg transition-colors ${
              showCallDropdown
                ? "bg-secondary text-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-secondary"
            }`}
            aria-label="Call options"
            aria-expanded={showCallDropdown}
            type="button"
          >
            <ChevronDown className={`w-4 h-4 transition-transform ${showCallDropdown ? "rotate-180" : ""}`} />
          </button>

          <CallDropdown
            isOpen={showCallDropdown}
            onClose={() => setShowCallDropdown(false)}
            onVideoCall={onVideoCall}
            onAudioCall={onAudioCall || onVideoCall}
            buttonRef={callDropdownButtonRef}
          />
        </div>

        <button
          onClick={onSearch}
          className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          aria-label="Search in conversation"
          type="button"
        >
          <Search className="w-5 h-5" />
        </button>

        <button
          className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          aria-label="More options"
          type="button"
        >
          <MoreVertical className="w-5 h-5" />
        </button>
      </div>
    </header>
  )
}
