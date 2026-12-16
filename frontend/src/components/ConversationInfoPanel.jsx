import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Check,
  ChevronRight,
  Image as ImageIcon,
  Loader2,
  LockKeyhole,
  LogOut,
  MessageSquare,
  MoreVertical,
  Pencil,
  Phone,
  Search,
  Star,
  UserPlus,
  Video,
  X,
} from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { ConfirmDialog } from "@/components/ui/ConfirmDialog"
import api from "../services/api"
import {
  avatarGradient,
  buildSharedContent,
  canEditGroup,
  filterMembers,
  initialsFor,
  memberActions,
  memberCountLabel,
  sortMembers,
  starredForConversation,
  userDisplayName,
} from "../lib/conversationInfo"
import { AttachmentThumb, SharedContentView } from "./ConversationMedia"

const MEMBER_SEARCH_THRESHOLD = 8

export function InfoAvatar({ name, src, seed, className = "h-10 w-10", textClassName = "text-sm" }) {
  return (
    <Avatar className={`${className} flex-shrink-0`}>
      <AvatarImage src={src || undefined} alt={name} />
      <AvatarFallback
        className={`font-semibold text-white ${textClassName}`}
        style={{ background: avatarGradient(seed || name) }}
      >
        {initialsFor(name)}
      </AvatarFallback>
    </Avatar>
  )
}

function AdminPill() {
  return (
    <span className="flex-shrink-0 rounded-md border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
      Admin
    </span>
  )
}

function Section({ children, className = "" }) {
  return <section className={`bg-card ${className}`}>{children}</section>
}

function RowButton({ icon: Icon, label, hint, trailing, onClick, danger = false, disabled = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex w-full items-center gap-4 px-5 py-3 text-left transition-colors hover:bg-secondary disabled:opacity-60 ${
        danger ? "text-destructive" : "text-foreground"
      }`}
    >
      <Icon className={`h-5 w-5 flex-shrink-0 ${danger ? "" : "text-muted-foreground"}`} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      {trailing}
    </button>
  )
}

function QuickAction({ icon: Icon, label, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-1 flex-col items-center gap-1.5 rounded-xl border border-border py-3 text-primary transition-colors hover:bg-secondary"
    >
      <Icon className="h-5 w-5" />
      <span className="text-xs font-medium">{label}</span>
    </button>
  )
}

/** ⋮ menu on a member row: Make/Dismiss admin and Remove. */
function MemberRowMenu({ member, actions, onAction }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", onPointerDown)
    document.addEventListener("keydown", onKeyDown, true)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown, true)
    }
  }, [open])

  const labels = {
    make_admin: "Make group admin",
    dismiss_admin: "Dismiss as admin",
    remove: `Remove ${member.name}`,
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={`Actions for ${member.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((value) => !value)
        }}
        className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
      >
        <MoreVertical className="h-4 w-4" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-56 rounded-xl border border-border bg-popover py-1 shadow-xl">
          {actions.map((action) => (
            <button
              key={action}
              role="menuitem"
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                setOpen(false)
                onAction(action, member)
              }}
              className={`w-full truncate px-4 py-2.5 text-left text-sm transition-colors hover:bg-secondary ${
                action === "remove" ? "text-destructive" : "text-foreground"
              }`}
            >
              {labels[action]}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function MemberProfileCard({ member, isSelf, onMessage, onClose }) {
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
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div role="dialog" aria-label={`${member.name} profile`} className="w-full max-w-xs rounded-2xl border border-border bg-card p-6 text-center shadow-2xl">
        <div className="flex justify-center">
          <InfoAvatar name={member.name} src={member.avatarUrl} seed={member.id} className="h-24 w-24" textClassName="text-3xl" />
        </div>
        <h3 className="mt-3 truncate text-lg font-semibold text-foreground">
          {member.name}
          {isSelf && <span className="font-normal text-muted-foreground"> (You)</span>}
        </h3>
        {member.username && <p className="text-sm text-muted-foreground">@{member.username}</p>}
        {member.isAdmin && (
          <div className="mt-2 flex justify-center">
            <AdminPill />
          </div>
        )}
        <div className="mt-5 flex flex-col gap-2">
          {!isSelf && (
            <button
              type="button"
              onClick={() => onMessage(member)}
              className="flex items-center justify-center gap-2 rounded-full bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <MessageSquare className="h-4 w-4" /> Message
            </button>
          )}
          <button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-secondary">
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * WhatsApp-style "Group info" / "Contact info" panel.
 *
 * Right-hand drawer next to the chat on wide screens (overlay on mid widths), full screen on
 * mobile. `details` is the live conversation (members, description, blocked state) from
 * useConversationDetails; `conversation` is the sidebar summary used until details arrive.
 */
export default function ConversationInfoPanel({
  conversation,
  details,
  detailsLoading = false,
  user,
  messages = [],
  decryptMessages,
  isMuted = false,
  onToggleMute,
  onClose,
  onAudioCall,
  onVideoCall,
  onSearch,
  onEncryptionInfo,
  onRefresh,
  onPatched,
  onExitGroup,
  onOpenDirectMessage,
  onBlockChanged,
  initialView = "main",
}) {
  const isGroup = conversation.type === "group"
  // initialView: "main" | "starred" | "media", or "exit" / "block" to open with that confirmation showing
  const [view, setView] = useState(["starred", "media"].includes(initialView) ? initialView : "main")
  const [error, setError] = useState("")
  const [confirm, setConfirm] = useState(
    initialView === "exit" || initialView === "block" ? { type: initialView } : null,
  )
  const [busy, setBusy] = useState(false)
  const [profileMember, setProfileMember] = useState(null)

  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState("")
  const [editingDescription, setEditingDescription] = useState(false)
  const [descriptionDraft, setDescriptionDraft] = useState("")
  const [saving, setSaving] = useState(false)

  const [addOpen, setAddOpen] = useState(false)
  const [addQuery, setAddQuery] = useState("")
  const [addResults, setAddResults] = useState([])
  const [addSearching, setAddSearching] = useState(false)
  const [addingId, setAddingId] = useState(null)
  const [memberQuery, setMemberQuery] = useState("")

  const [starred, setStarred] = useState([])
  const [starredLoading, setStarredLoading] = useState(true)

  const panelRef = useRef(null)

  const members = useMemo(() => details?.members || [], [details?.members])
  const sortedMembers = useMemo(() => sortMembers(members, user.id), [members, user.id])
  const visibleMembers = useMemo(() => filterMembers(sortedMembers, memberQuery), [sortedMembers, memberQuery])
  const isAdmin = isGroup && canEditGroup(members, user.id)
  const memberCount = members.length || details?.member_count || conversation.member_count || 0

  const other = details?.other_user || conversation.other_user || null
  const title = isGroup
    ? (details?.title || conversation.title || "Group")
    : userDisplayName(other)
  const avatarSrc = isGroup ? (details?.avatar_url || conversation.avatar_url) : other?.avatar_url
  const description = isGroup ? (details?.description ?? conversation.description ?? "") : ""
  const creator = members.find((member) => member.id === details?.created_by)
  const blockedByMe = Boolean(details?.blocked_by_me)

  const sharedContent = useMemo(() => buildSharedContent(messages), [messages])

  // Starred messages for this chat (the API is account-wide, so filter and decrypt locally).
  useEffect(() => {
    let cancelled = false
    setStarredLoading(true)
    ;(async () => {
      try {
        const data = await api.getStarredMessages(200)
        let mine = starredForConversation(data.messages, conversation.id)
        if (!isGroup && mine.length > 0 && decryptMessages) mine = await decryptMessages(mine)
        if (!cancelled) setStarred(mine)
      } catch (loadError) {
        console.error("Failed to load starred messages:", loadError)
        if (!cancelled) setStarred([])
      } finally {
        if (!cancelled) setStarredLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [conversation.id, isGroup, decryptMessages])

  // Esc closes the panel unless a nested overlay already handled it.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (view !== "main") setView("main")
      else onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [onClose, view])

  // Debounced user search for "Add member".
  useEffect(() => {
    if (!addOpen || addQuery.trim().length < 2) {
      setAddResults([])
      return undefined
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      setAddSearching(true)
      try {
        const data = await api.searchUsers(addQuery.trim())
        const memberIds = new Set(members.map((member) => member.id))
        if (!cancelled) setAddResults((data.users || []).filter((candidate) => !memberIds.has(candidate.id)))
      } catch (searchError) {
        if (!cancelled) setError(searchError.message || "Search failed")
      } finally {
        if (!cancelled) setAddSearching(false)
      }
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [addOpen, addQuery, members])

  const run = useCallback(async (task, fallbackMessage) => {
    setError("")
    try {
      return await task()
    } catch (taskError) {
      setError(taskError.message || fallbackMessage)
      return undefined
    }
  }, [])

  const saveName = async () => {
    const next = nameDraft.trim()
    if (!next || next === title) {
      setEditingName(false)
      return
    }
    setSaving(true)
    const updated = await run(() => api.updateConversation(conversation.id, { title: next }), "Failed to rename group")
    setSaving(false)
    if (updated) {
      onPatched?.({ title: next })
      setEditingName(false)
    }
  }

  const saveDescription = async () => {
    const next = descriptionDraft.trim()
    if (next === description) {
      setEditingDescription(false)
      return
    }
    setSaving(true)
    const updated = await run(() => api.updateConversation(conversation.id, { description: next }), "Failed to save description")
    setSaving(false)
    if (updated) {
      onPatched?.({ description: next })
      setEditingDescription(false)
    }
  }

  const addMember = async (candidate) => {
    setAddingId(candidate.id)
    const result = await run(() => api.addMember(conversation.id, candidate.id), "Failed to add member")
    setAddingId(null)
    if (result) {
      setAddResults((previous) => previous.filter((item) => item.id !== candidate.id))
      setAddQuery("")
      setAddOpen(false)
      await onRefresh?.()
    }
  }

  const handleMemberAction = (action, member) => {
    if (action === "remove") {
      setConfirm({ type: "remove", member })
      return
    }
    const role = action === "make_admin" ? "admin" : "member"
    void (async () => {
      const result = await run(() => api.updateMemberRole(conversation.id, member.id, role), "Failed to change role")
      if (result) await onRefresh?.()
    })()
  }

  const runConfirmed = async () => {
    if (!confirm) return
    setBusy(true)
    if (confirm.type === "remove") {
      const result = await run(() => api.removeMember(conversation.id, confirm.member.id), "Failed to remove member")
      if (result) await onRefresh?.()
    } else if (confirm.type === "exit") {
      const result = await run(() => api.removeMember(conversation.id, user.id), "Failed to exit group")
      if (result) onExitGroup?.(conversation.id)
    } else if (confirm.type === "block") {
      const username = other?.username
      const result = await run(
        () => (blockedByMe ? api.unblockUser(username) : api.blockUser(username)),
        "Failed to update block",
      )
      if (result) {
        await onRefresh?.()
        onBlockChanged?.(!blockedByMe)
      }
    }
    setBusy(false)
    setConfirm(null)
  }

  const unstar = async (message) => {
    await run(() => api.unstarMessage(message.id), "Failed to unstar message")
    setStarred((previous) => previous.filter((item) => item.id !== message.id))
  }

  const messageMember = (member) => {
    setProfileMember(null)
    void onOpenDirectMessage?.(member.id)
  }

  // --- Sub views -----------------------------------------------------------

  const shell = (children) => (
    <aside
      ref={panelRef}
      aria-label={isGroup ? "Group info" : "Contact info"}
      className="fixed inset-0 z-40 flex flex-col bg-background md:inset-y-0 md:left-auto md:right-0 md:w-[400px] md:border-l md:border-border md:shadow-2xl xl:static xl:z-auto xl:flex-shrink-0 xl:shadow-none"
    >
      {children}
    </aside>
  )

  if (view === "media") {
    return shell(
      <SharedContentView content={sharedContent} title="Media, links and docs" onBack={() => setView("main")} />,
    )
  }

  if (view === "starred") {
    return shell(
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-3 border-b border-border bg-card px-4 py-3">
          <button type="button" onClick={() => setView("main")} aria-label="Back" className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h2 className="text-base font-medium text-foreground">Starred messages</h2>
        </div>
        <div className="flex-1 overflow-y-auto">
          {starredLoading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : starred.length === 0 ? (
            <div className="px-6 py-16 text-center text-muted-foreground">
              <Star className="mx-auto mb-3 h-10 w-10 opacity-50" />
              <p className="text-sm">No starred messages in this chat</p>
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {starred.map((message) => (
                <li key={message.id} className="flex items-start gap-3 px-4 py-3">
                  <InfoAvatar name={userDisplayName(message.sender)} src={message.sender?.avatar_url} seed={message.sender?.id} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-medium text-foreground">{userDisplayName(message.sender)}</span>
                      <span className="flex-shrink-0 text-xs text-muted-foreground">
                        {new Date(message.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-3 break-words text-sm text-foreground">{message.body_text || message.content}</p>
                  </div>
                  <button type="button" onClick={() => void unstar(message)} aria-label="Unstar message" className="rounded-lg p-1.5 text-yellow-500 hover:bg-yellow-500/10">
                    <Star className="h-4 w-4 fill-current" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>,
    )
  }

  // --- Main view -----------------------------------------------------------

  const previewMedia = sharedContent.media.slice(0, 4)
  const hiddenMediaCount = Math.max(sharedContent.media.length - previewMedia.length, 0)
  const showMemberSearch = members.length > MEMBER_SEARCH_THRESHOLD

  return shell(
    <>
      <div className="flex items-center gap-3 border-b border-border bg-card px-4 py-3">
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground">
          <X className="hidden h-5 w-5 md:block" />
          <ArrowLeft className="h-5 w-5 md:hidden" />
        </button>
        <h2 className="text-base font-medium text-foreground">{isGroup ? "Group info" : "Contact info"}</h2>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto">
        {error && (
          <div role="alert" className="mx-4 mt-3 flex items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <span>{error}</span>
            <button type="button" aria-label="Dismiss error" onClick={() => setError("")}><X className="h-4 w-4" /></button>
          </div>
        )}

        {/* Hero */}
        <Section className="flex flex-col items-center px-6 pb-5 pt-7">
          <InfoAvatar name={title} src={avatarSrc} seed={conversation.id} className="h-28 w-28" textClassName="text-4xl" />

          {isGroup && editingName ? (
            <div className="mt-4 flex w-full items-center gap-2">
              <input
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveName()
                  if (event.key === "Escape") {
                    event.preventDefault()
                    event.stopPropagation()
                    setEditingName(false)
                  }
                }}
                maxLength={100}
                aria-label="Group name"
                autoFocus
                className="min-w-0 flex-1 border-b-2 border-primary bg-transparent py-1 text-center text-xl font-medium text-foreground outline-none"
              />
              <button type="button" onClick={() => void saveName()} disabled={saving || !nameDraft.trim()} aria-label="Save group name" className="rounded-full p-1.5 text-primary hover:bg-primary/10 disabled:opacity-50">
                {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Check className="h-5 w-5" />}
              </button>
            </div>
          ) : (
            <div className="mt-4 flex max-w-full items-center gap-2">
              <h3 className="truncate text-xl font-medium text-foreground">{title}</h3>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(title)
                    setEditingName(true)
                  }}
                  aria-label="Edit group name"
                  className="rounded-full p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              )}
            </div>
          )}

          {isGroup ? (
            <p className="mt-1 text-sm text-muted-foreground">Group · {memberCountLabel(memberCount)}</p>
          ) : (
            other?.username && <p className="mt-1 text-sm text-muted-foreground">@{other.username}</p>
          )}
        </Section>

        {/* Quick actions */}
        <Section className="flex gap-2 px-4 py-3">
          <QuickAction icon={Phone} label="Audio" onClick={onAudioCall} />
          <QuickAction icon={Video} label="Video" onClick={onVideoCall} />
          <QuickAction icon={Search} label="Search" onClick={onSearch} />
        </Section>

        {/* Description */}
        {isGroup && (isAdmin || description) && (
          <Section className="px-5 py-3">
            {editingDescription ? (
              <div className="space-y-2">
                <textarea
                  value={descriptionDraft}
                  onChange={(event) => setDescriptionDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault()
                      event.stopPropagation()
                      setEditingDescription(false)
                    }
                  }}
                  maxLength={500}
                  rows={4}
                  aria-label="Group description"
                  placeholder="Add group description"
                  autoFocus
                  className="w-full resize-none rounded-lg border border-border bg-background p-2 text-sm text-foreground outline-none focus:border-primary"
                />
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">{descriptionDraft.length}/500</span>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setEditingDescription(false)} className="rounded-full px-3 py-1.5 text-sm text-muted-foreground hover:bg-secondary">Cancel</button>
                    <button type="button" onClick={() => void saveDescription()} disabled={saving} className="rounded-full bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-60">
                      {saving ? "Saving…" : "Save"}
                    </button>
                  </div>
                </div>
              </div>
            ) : isAdmin ? (
              <button
                type="button"
                onClick={() => {
                  setDescriptionDraft(description)
                  setEditingDescription(true)
                }}
                className="w-full text-left"
                aria-label={description ? "Edit group description" : "Add group description"}
              >
                {description ? (
                  <p className="whitespace-pre-wrap break-words text-sm text-foreground">{description}</p>
                ) : (
                  <p className="text-sm text-primary">Add group description</p>
                )}
              </button>
            ) : (
              <p className="whitespace-pre-wrap break-words text-sm text-foreground">{description}</p>
            )}
            {!editingDescription && details?.created_at && (
              <p className="mt-2 text-xs text-muted-foreground">
                Created{creator ? ` by ${creator.name}` : ""}, {new Date(details.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
              </p>
            )}
          </Section>
        )}

        {/* Media, links and docs */}
        <Section className="py-1">
          <RowButton
            icon={ImageIcon}
            label="Media, links and docs"
            onClick={() => setView("media")}
            trailing={(
              <span className="flex items-center gap-1 text-sm text-muted-foreground">
                {sharedContent.total}
                <ChevronRight className="h-4 w-4" />
              </span>
            )}
          />
          {previewMedia.length > 0 && (
            <div className="grid grid-cols-4 gap-1.5 px-5 pb-3">
              {previewMedia.map((item, index) => (
                <div key={item.key} className="relative">
                  <AttachmentThumb item={item} onClick={() => setView("media")} />
                  {index === previewMedia.length - 1 && hiddenMediaCount > 0 && (
                    <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-black/60 text-sm font-medium text-white">
                      +{hiddenMediaCount}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </Section>

        {/* Starred, mute, encryption */}
        <Section className="py-1">
          <RowButton
            icon={Star}
            label="Starred messages"
            onClick={() => setView("starred")}
            trailing={(
              <span className="flex items-center gap-1 text-sm text-muted-foreground">
                {starredLoading ? "" : starred.length}
                <ChevronRight className="h-4 w-4" />
              </span>
            )}
          />
          <RowButton
            icon={isMuted ? BellOff : Bell}
            label="Mute notifications"
            onClick={onToggleMute}
            trailing={(
              <span
                role="switch"
                aria-checked={isMuted}
                aria-label="Mute notifications"
                className={`relative h-5 w-9 flex-shrink-0 rounded-full transition-colors ${isMuted ? "bg-primary" : "bg-muted"}`}
              >
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${isMuted ? "left-[18px]" : "left-0.5"}`} />
              </span>
            )}
          />
          {!isGroup && (
            <RowButton
              icon={LockKeyhole}
              label="Encryption"
              hint="Messages are end-to-end encrypted. Tap to verify."
              onClick={onEncryptionInfo}
            />
          )}
        </Section>

        {/* Members */}
        {isGroup && (
          <Section className="py-2">
            <div className="flex items-center justify-between px-5 py-2">
              <h3 className="text-sm text-muted-foreground">{memberCountLabel(memberCount)}</h3>
            </div>

            {showMemberSearch && (
              <div className="px-4 pb-2">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    value={memberQuery}
                    onChange={(event) => setMemberQuery(event.target.value)}
                    placeholder="Search members"
                    aria-label="Search members"
                    className="w-full rounded-lg bg-secondary py-2 pl-9 pr-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>
            )}

            {isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => setAddOpen((value) => !value)}
                  aria-expanded={addOpen}
                  className="flex w-full items-center gap-4 px-5 py-3 text-left transition-colors hover:bg-secondary"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
                    <UserPlus className="h-5 w-5" />
                  </span>
                  <span className="text-sm text-foreground">Add member</span>
                </button>
                {addOpen && (
                  <div className="space-y-2 px-4 pb-3">
                    <input
                      value={addQuery}
                      onChange={(event) => setAddQuery(event.target.value)}
                      placeholder="Search by username"
                      aria-label="Search users to add"
                      autoFocus
                      className="w-full rounded-lg bg-secondary px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-primary"
                    />
                    {addSearching && <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />}
                    {!addSearching && addResults.map((candidate) => (
                      <button
                        key={candidate.id}
                        type="button"
                        onClick={() => void addMember(candidate)}
                        disabled={addingId === candidate.id}
                        className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-secondary disabled:opacity-60"
                      >
                        <InfoAvatar name={userDisplayName(candidate)} src={candidate.avatar_url} seed={candidate.id} className="h-9 w-9" textClassName="text-xs" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">{userDisplayName(candidate)}</span>
                          <span className="block truncate text-xs text-muted-foreground">@{candidate.username}</span>
                        </span>
                        {addingId === candidate.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4 text-primary" />}
                      </button>
                    ))}
                    {!addSearching && addQuery.trim().length >= 2 && addResults.length === 0 && (
                      <p className="py-2 text-center text-sm text-muted-foreground">No users found</p>
                    )}
                  </div>
                )}
              </>
            )}

            {detailsLoading && members.length === 0 ? (
              <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            ) : (
              <ul>
                {visibleMembers.map((member) => {
                  const actions = memberActions({ members, viewerId: user.id, target: member })
                  const isSelf = member.id === user.id
                  return (
                    <li key={member.id} className="group flex items-center gap-1 pr-3 transition-colors hover:bg-secondary/60">
                      <button
                        type="button"
                        onClick={() => setProfileMember(member)}
                        className="flex min-w-0 flex-1 items-center gap-3 px-5 py-2.5 text-left"
                      >
                        <InfoAvatar name={member.name} src={member.avatarUrl} seed={member.id} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">{isSelf ? "You" : member.name}</span>
                          {member.username && (
                            <span className="block truncate text-xs text-muted-foreground">@{member.username}</span>
                          )}
                        </span>
                        {member.isAdmin && <AdminPill />}
                      </button>
                      {actions.length > 0 && <MemberRowMenu member={member} actions={actions} onAction={handleMemberAction} />}
                    </li>
                  )
                })}
                {visibleMembers.length === 0 && (
                  <li className="px-5 py-4 text-center text-sm text-muted-foreground">No members match “{memberQuery}”</li>
                )}
              </ul>
            )}
          </Section>
        )}

        {/* Footer actions */}
        <Section className="mb-2 py-1">
          {isGroup ? (
            <RowButton icon={LogOut} label="Exit group" danger onClick={() => setConfirm({ type: "exit" })} />
          ) : (
            <RowButton
              icon={Ban}
              label={blockedByMe ? `Unblock ${title}` : `Block ${title}`}
              danger
              onClick={() => setConfirm({ type: "block" })}
              disabled={!other?.username}
            />
          )}
        </Section>
      </div>

      {profileMember && (
        <MemberProfileCard
          member={profileMember}
          isSelf={profileMember.id === user.id}
          onMessage={messageMember}
          onClose={() => setProfileMember(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        danger={confirm?.type !== "block" || !blockedByMe}
        busy={busy}
        title={
          confirm?.type === "remove" ? `Remove ${confirm.member.name}?`
            : confirm?.type === "exit" ? `Exit “${title}”?`
              : blockedByMe ? `Unblock ${title}?` : `Block ${title}?`
        }
        message={
          confirm?.type === "remove" ? "They will no longer be able to read or send messages in this group."
            : confirm?.type === "exit" ? "You will stop receiving messages from this group."
              : blockedByMe ? "They will be able to start new chats with you again."
                : "They won't be able to start new chats with you."
        }
        confirmLabel={
          confirm?.type === "remove" ? "Remove"
            : confirm?.type === "exit" ? "Exit group"
              : blockedByMe ? "Unblock" : "Block"
        }
        onConfirm={() => void runConfirmed()}
        onCancel={() => setConfirm(null)}
      />
    </>,
  )
}
