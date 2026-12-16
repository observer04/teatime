// Pure data helpers for the group/contact info panels and the chat header menu.
// Nothing here touches React, the network or storage so it can be unit tested directly.

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/gi
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/

/** Name to show for a user-like object: display name, then username. */
export function userDisplayName(user, fallback = 'Unknown') {
  if (!user) return fallback
  const display = (user.display_name ?? user.displayName ?? '').trim()
  if (display) return display
  const username = (user.username ?? '').trim()
  return username || fallback
}

/** Up to two initials for a name; never returns an empty string. */
export function initialsFor(name, fallback = 'U') {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return fallback
  if (words.length === 1) return Array.from(words[0]).slice(0, 2).join('').toUpperCase()
  return (Array.from(words[0])[0] + Array.from(words[1])[0]).toUpperCase()
}

/** Deterministic gradient for avatars without an image (stable per id/name). */
const GRADIENTS = [
  ['#34d399', '#0f766e'],
  ['#22d3ee', '#1d4ed8'],
  ['#a3e635', '#15803d'],
  ['#fbbf24', '#b45309'],
  ['#f472b6', '#7e22ce'],
  ['#60a5fa', '#4338ca'],
  ['#fb923c', '#be123c'],
  ['#2dd4bf', '#0369a1'],
]

export function avatarGradient(seed) {
  const text = String(seed ?? '')
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0
  }
  const [from, to] = GRADIENTS[hash % GRADIENTS.length]
  return `linear-gradient(135deg, ${from}, ${to})`
}

/**
 * Flatten a member as returned by GET /conversations/{id}
 * ({ user_id, role, joined_at, user: { id, username, display_name, avatar_url } })
 * into one flat shape. The legacy flat shape ({ id, username, role }) is accepted as well so
 * search results and optimistic entries can flow through the same code.
 */
export function normalizeMember(raw) {
  if (!raw) return null
  const user = raw.user || raw
  const id = raw.user_id || user.id || raw.id
  if (!id) return null
  const username = user.username || ''
  return {
    id,
    username,
    displayName: (user.display_name || '').trim(),
    name: userDisplayName(user),
    avatarUrl: user.avatar_url || '',
    role: raw.role === 'admin' ? 'admin' : 'member',
    isAdmin: raw.role === 'admin',
    joinedAt: raw.joined_at || null,
  }
}

export function normalizeMembers(rawMembers) {
  return (rawMembers || []).map(normalizeMember).filter(Boolean)
}

/** "You" first, then admins, then everyone else alphabetically (case-insensitive). */
export function sortMembers(members, currentUserId) {
  const rank = (member) => {
    if (member.id === currentUserId) return 0
    return member.isAdmin ? 1 : 2
  }
  return [...members].sort((left, right) => {
    const byRank = rank(left) - rank(right)
    if (byRank !== 0) return byRank
    return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
  })
}

export function filterMembers(members, query) {
  const needle = String(query ?? '').trim().toLowerCase()
  if (!needle) return members
  return members.filter((member) => (
    member.name.toLowerCase().includes(needle) || member.username.toLowerCase().includes(needle)
  ))
}

export function isAdminIn(members, userId) {
  return members.some((member) => member.id === userId && member.isAdmin)
}

/**
 * Actions an admin viewer may take on a member row. Never on yourself, never for non-admins.
 * Returns an ordered list of 'make_admin' | 'dismiss_admin' | 'remove'.
 */
export function memberActions({ members, viewerId, target }) {
  if (!target || target.id === viewerId) return []
  if (!isAdminIn(members, viewerId)) return []
  return [target.isAdmin ? 'dismiss_admin' : 'make_admin', 'remove']
}

/** Only admins may rename the group, edit its description and add members. */
export function canEditGroup(members, viewerId) {
  return isAdminIn(members, viewerId)
}

export function memberCountLabel(count) {
  return `${count} ${count === 1 ? 'member' : 'members'}`
}

// ----------------------------------------------------------------------------
// Shared media, docs and links (built client-side from loaded messages)
// ----------------------------------------------------------------------------

function attachmentKind(mimeType) {
  if (mimeType?.startsWith('image/')) return 'image'
  if (mimeType?.startsWith('video/')) return 'video'
  if (mimeType?.startsWith('audio/')) return 'audio'
  return 'doc'
}

export function extractLinks(text) {
  const found = []
  for (const match of String(text ?? '').matchAll(URL_PATTERN)) {
    const url = match[0].replace(TRAILING_PUNCTUATION, '')
    if (!url) continue
    try {
      const parsed = new URL(url)
      found.push({ url, host: parsed.host.replace(/^www\./, '') })
    } catch {
      // not a valid URL, ignore
    }
  }
  return found
}

/**
 * Split a conversation's messages into media (images/videos), docs (everything else attached)
 * and links, newest first. E2EE DMs keep file metadata inside the decrypted envelope, so the
 * decrypted `e2ee_attachment` descriptor takes precedence over the server's attachment row.
 */
export function buildSharedContent(messages) {
  const media = []
  const docs = []
  const links = []

  for (const message of messages || []) {
    const createdAt = message.created_at
    const senderId = message.user_id || message.sender_id || message.sender?.id || null
    const attachment = message.attachment
    const encrypted = message.e2ee_attachment || null

    if (attachment?.id) {
      const mimeType = encrypted?.mime_type || attachment.mime_type || ''
      const kind = attachmentKind(mimeType)
      const item = {
        key: `${message.id || message.client_message_id || attachment.id}:${attachment.id}`,
        messageId: message.id || null,
        attachmentId: attachment.id,
        kind,
        mimeType,
        filename: encrypted?.filename || attachment.filename || 'Attachment',
        sizeBytes: encrypted?.size_bytes || attachment.size_bytes || 0,
        encryptedMedia: encrypted,
        createdAt,
        senderId,
      }
      if (kind === 'image' || kind === 'video') media.push(item)
      else docs.push(item)
    }

    const text = message.body_text || message.content || ''
    for (const link of extractLinks(text)) {
      links.push({
        key: `${message.id || message.client_message_id || createdAt}:${link.url}`,
        messageId: message.id || null,
        url: link.url,
        host: link.host,
        text,
        createdAt,
        senderId,
      })
    }
  }

  const newestFirst = (left, right) => (
    new Date(right.createdAt || 0).getTime() - new Date(left.createdAt || 0).getTime()
  )
  media.sort(newestFirst)
  docs.sort(newestFirst)
  links.sort(newestFirst)

  return { media, docs, links, total: media.length + docs.length + links.length }
}

// ----------------------------------------------------------------------------
// Starred messages
// ----------------------------------------------------------------------------

/** The starred-messages API is account-wide; keep only this conversation's entries. */
export function starredForConversation(starred, conversationId) {
  return (starred || []).filter((message) => message.conversation_id === conversationId)
}

// ----------------------------------------------------------------------------
// Live conversation list updates from WebSocket room events
// ----------------------------------------------------------------------------

/**
 * Apply a `room.*` WebSocket event to the conversation list.
 * Returns the next list plus flags for the caller:
 *  - removedSelf: the current user was removed from / left this conversation
 *  - needsReload: the current user was added to a conversation the list doesn't have yet
 */
export function applyRoomEvent(conversations, type, payload, currentUserId) {
  const conversationId = payload?.conversation_id
  const result = { conversations, removedSelf: false, needsReload: false }
  if (!conversationId) return result

  const known = conversations.some((conversation) => conversation.id === conversationId)

  if (type === 'room.updated') {
    result.conversations = conversations.map((conversation) => {
      if (conversation.id !== conversationId) return conversation
      const next = { ...conversation }
      if (typeof payload.title === 'string' && payload.title) next.title = payload.title
      if (typeof payload.description === 'string') next.description = payload.description
      return next
    })
    return result
  }

  if (type === 'room.member_joined') {
    if (payload.user_id === currentUserId) {
      result.needsReload = !known
      return result
    }
    result.conversations = conversations.map((conversation) => (
      conversation.id === conversationId
        ? { ...conversation, member_count: (conversation.member_count || 0) + 1 }
        : conversation
    ))
    return result
  }

  if (type === 'room.member_left') {
    if (payload.user_id === currentUserId) {
      result.removedSelf = known
      result.conversations = conversations.filter((conversation) => conversation.id !== conversationId)
      return result
    }
    result.conversations = conversations.map((conversation) => (
      conversation.id === conversationId
        ? { ...conversation, member_count: Math.max((conversation.member_count || 1) - 1, 1) }
        : conversation
    ))
    return result
  }

  return result
}

// ----------------------------------------------------------------------------
// Chat header ⋮ menu
// ----------------------------------------------------------------------------

/**
 * Describe the ⋮ menu entries for a conversation. The caller maps ids to handlers.
 * Clear chat and Delete chat are intentionally absent: the backend has no endpoint for them.
 */
export function buildChatMenuItems({ isGroup, isMuted, isArchived, isBlocked }) {
  const items = [
    { id: 'info', label: isGroup ? 'Group info' : 'Contact info' },
    { id: 'search', label: 'Search' },
    { id: 'mute', label: isMuted ? 'Unmute notifications' : 'Mute notifications' },
    { id: 'starred', label: 'Starred messages' },
    { id: 'archive', label: isArchived ? 'Unarchive chat' : 'Archive chat' },
  ]
  if (isGroup) {
    items.push({ id: 'exit', label: 'Exit group', danger: true, separated: true })
  } else {
    items.push({ id: 'block', label: isBlocked ? 'Unblock' : 'Block', danger: true, separated: true })
  }
  return items
}
