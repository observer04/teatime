import { describe, expect, it } from 'vitest'
import {
  applyRoomEvent,
  avatarGradient,
  buildChatMenuItems,
  buildSharedContent,
  canEditGroup,
  extractLinks,
  filterMembers,
  initialsFor,
  memberActions,
  memberCountLabel,
  normalizeMember,
  normalizeMembers,
  sortMembers,
  starredForConversation,
  userDisplayName,
} from '../conversationInfo'

// Exactly what GET /conversations/{id} returns for members (domain.ConversationMember).
const apiMembers = [
  {
    conversation_id: 'c1',
    user_id: 'u-zed',
    role: 'member',
    joined_at: '2026-01-02T00:00:00Z',
    user: { id: 'u-zed', username: 'zed', display_name: 'Zed Zebra', avatar_url: '' },
  },
  {
    conversation_id: 'c1',
    user_id: 'u-me',
    role: 'member',
    joined_at: '2026-01-02T00:00:00Z',
    user: { id: 'u-me', username: 'me_user' },
  },
  {
    conversation_id: 'c1',
    user_id: 'u-amy',
    role: 'admin',
    joined_at: '2026-01-01T00:00:00Z',
    user: { id: 'u-amy', username: 'amy', display_name: 'Amy Admin', avatar_url: 'https://img/amy.png' },
  },
  {
    conversation_id: 'c1',
    user_id: 'u-bob',
    role: 'member',
    joined_at: '2026-01-03T00:00:00Z',
    user: { id: 'u-bob', username: 'bob' },
  },
]

describe('name helpers (the "??" regression)', () => {
  it('maps the nested API member shape to a flat member with a name', () => {
    const [zed] = normalizeMembers(apiMembers)
    expect(zed).toMatchObject({
      id: 'u-zed',
      username: 'zed',
      displayName: 'Zed Zebra',
      name: 'Zed Zebra',
      role: 'member',
      isAdmin: false,
    })
  })

  it('falls back to username when display_name is missing or blank', () => {
    expect(normalizeMember(apiMembers[1]).name).toBe('me_user')
    expect(normalizeMember({ user_id: 'x', role: 'member', user: { id: 'x', username: 'xx', display_name: '   ' } }).name).toBe('xx')
    expect(userDisplayName({ username: 'solo' })).toBe('solo')
    expect(userDisplayName({ display_name: 'Name', username: 'u' })).toBe('Name')
  })

  it('still understands the legacy flat shape and drops entries without an id', () => {
    expect(normalizeMember({ id: 'flat', username: 'flat', role: 'admin' })).toMatchObject({ id: 'flat', name: 'flat', isAdmin: true })
    expect(normalizeMembers([null, {}, { user: {} }])).toEqual([])
  })

  it('never produces blank or ?? initials', () => {
    expect(initialsFor('Amy Admin')).toBe('AA')
    expect(initialsFor('bob')).toBe('BO')
    expect(initialsFor('  ')).toBe('U')
    expect(initialsFor(undefined)).toBe('U')
    expect(initialsFor('  Book   Club  ')).toBe('BC')
    for (const member of normalizeMembers(apiMembers)) {
      expect(initialsFor(member.name)).not.toMatch(/\?/)
      expect(initialsFor(member.name).length).toBeGreaterThan(0)
    }
  })

  it('gives a stable gradient per seed', () => {
    expect(avatarGradient('abc')).toBe(avatarGradient('abc'))
    expect(avatarGradient('abc')).toMatch(/^linear-gradient/)
  })
})

describe('sortMembers', () => {
  it('puts You first, then admins, then the rest alphabetically', () => {
    const sorted = sortMembers(normalizeMembers(apiMembers), 'u-me').map((member) => member.id)
    expect(sorted).toEqual(['u-me', 'u-amy', 'u-bob', 'u-zed'])
  })

  it('keeps You first even when you are an admin, other admins next', () => {
    const members = normalizeMembers(apiMembers).map((member) => (
      member.id === 'u-zed' ? { ...member, isAdmin: true, role: 'admin' } : member
    ))
    const sorted = sortMembers(members, 'u-zed').map((member) => member.id)
    expect(sorted).toEqual(['u-zed', 'u-amy', 'u-bob', 'u-me'])
  })

  it('does not mutate its input', () => {
    const members = normalizeMembers(apiMembers)
    const before = members.map((member) => member.id)
    sortMembers(members, 'u-me')
    expect(members.map((member) => member.id)).toEqual(before)
  })
})

describe('role logic', () => {
  const members = normalizeMembers(apiMembers)
  const byId = (id) => members.find((member) => member.id === id)

  it('lets an admin promote members, dismiss admins and remove, but never act on themselves', () => {
    expect(memberActions({ members, viewerId: 'u-amy', target: byId('u-bob') })).toEqual(['make_admin', 'remove'])
    expect(memberActions({ members: members.map((m) => (m.id === 'u-bob' ? { ...m, isAdmin: true } : m)), viewerId: 'u-amy', target: { ...byId('u-bob'), isAdmin: true } }))
      .toEqual(['dismiss_admin', 'remove'])
    expect(memberActions({ members, viewerId: 'u-amy', target: byId('u-amy') })).toEqual([])
  })

  it('gives non-admins no member actions', () => {
    expect(memberActions({ members, viewerId: 'u-me', target: byId('u-bob') })).toEqual([])
    expect(memberActions({ members, viewerId: 'u-me', target: byId('u-amy') })).toEqual([])
    expect(canEditGroup(members, 'u-me')).toBe(false)
    expect(canEditGroup(members, 'u-amy')).toBe(true)
  })

  it('handles missing target and unknown viewer', () => {
    expect(memberActions({ members, viewerId: 'u-amy', target: null })).toEqual([])
    expect(memberActions({ members, viewerId: 'ghost', target: byId('u-bob') })).toEqual([])
  })
})

describe('member search and labels', () => {
  const members = normalizeMembers(apiMembers)

  it('matches on display name and username, case-insensitively', () => {
    expect(filterMembers(members, 'AMY').map((m) => m.id)).toEqual(['u-amy'])
    expect(filterMembers(members, 'zebra').map((m) => m.id)).toEqual(['u-zed'])
    expect(filterMembers(members, 'me_u').map((m) => m.id)).toEqual(['u-me'])
    expect(filterMembers(members, '  ')).toHaveLength(4)
    expect(filterMembers(members, 'nobody')).toEqual([])
  })

  it('pluralises member counts', () => {
    expect(memberCountLabel(1)).toBe('1 member')
    expect(memberCountLabel(3)).toBe('3 members')
  })
})

describe('shared media, docs and links', () => {
  const messages = [
    { id: 'm1', created_at: '2026-03-01T10:00:00Z', sender_id: 'u1', body_text: 'see https://example.com/a, and (https://www.test.org/x).', attachment: null },
    { id: 'm2', created_at: '2026-03-02T10:00:00Z', sender_id: 'u2', body_text: '', attachment: { id: 'a-img', mime_type: 'image/png', filename: 'p.png', size_bytes: 10 } },
    { id: 'm3', created_at: '2026-03-03T10:00:00Z', sender_id: 'u1', body_text: 'report', attachment: { id: 'a-pdf', mime_type: 'application/pdf', filename: 'r.pdf', size_bytes: 2048 } },
    { id: 'm4', created_at: '2026-03-04T10:00:00Z', sender_id: 'u1', body_text: '', attachment: { id: 'a-enc', mime_type: 'application/octet-stream', filename: 'blob', size_bytes: 5 }, e2ee_attachment: { mime_type: 'video/mp4', filename: 'clip.mp4', size_bytes: 999 } },
    { id: 'm5', created_at: '2026-03-05T10:00:00Z', sender_id: 'u1', body_text: 'voice', attachment: { id: 'a-aud', mime_type: 'audio/ogg', filename: 'v.ogg', size_bytes: 1 } },
  ]

  it('splits into media, docs (incl. audio) and links, newest first', () => {
    const content = buildSharedContent(messages)
    expect(content.media.map((item) => item.attachmentId)).toEqual(['a-enc', 'a-img'])
    expect(content.docs.map((item) => item.attachmentId)).toEqual(['a-aud', 'a-pdf'])
    expect(content.links.map((link) => link.url)).toEqual(['https://example.com/a', 'https://www.test.org/x'])
    expect(content.total).toBe(6)
  })

  it('prefers decrypted E2EE metadata over the server attachment row', () => {
    const [video] = buildSharedContent(messages).media
    expect(video).toMatchObject({ kind: 'video', filename: 'clip.mp4', sizeBytes: 999, mimeType: 'video/mp4' })
    expect(video.encryptedMedia).toEqual({ mime_type: 'video/mp4', filename: 'clip.mp4', size_bytes: 999 })
  })

  it('extracts links without trailing punctuation and ignores junk', () => {
    expect(extractLinks('go to https://a.io/x?y=1. then http://b.dev/z), no ftp://x').map((l) => l.url))
      .toEqual(['https://a.io/x?y=1', 'http://b.dev/z'])
    expect(extractLinks('https://www.host.com/p')[0].host).toBe('host.com')
    expect(extractLinks('')).toEqual([])
    expect(extractLinks(null)).toEqual([])
  })

  it('handles empty input', () => {
    expect(buildSharedContent(undefined)).toEqual({ media: [], docs: [], links: [], total: 0 })
  })
})

describe('starredForConversation', () => {
  it('keeps only this conversation', () => {
    const starred = [{ id: 1, conversation_id: 'a' }, { id: 2, conversation_id: 'b' }, { id: 3, conversation_id: 'a' }]
    expect(starredForConversation(starred, 'a').map((m) => m.id)).toEqual([1, 3])
    expect(starredForConversation(undefined, 'a')).toEqual([])
  })
})

describe('applyRoomEvent', () => {
  const list = [
    { id: 'c1', type: 'group', title: 'Old', member_count: 3 },
    { id: 'c2', type: 'group', title: 'Other', member_count: 2 },
  ]

  it('applies renames and description changes', () => {
    const renamed = applyRoomEvent(list, 'room.updated', { conversation_id: 'c1', title: 'New' }, 'me')
    expect(renamed.conversations[0].title).toBe('New')
    expect(renamed.conversations[1]).toBe(list[1])

    const described = applyRoomEvent(list, 'room.updated', { conversation_id: 'c1', title: 'Old', description: 'hi' }, 'me')
    expect(described.conversations[0].description).toBe('hi')

    // a cleared description arrives as an empty string and must clear it
    const withDesc = [{ ...list[0], description: 'hi' }]
    expect(applyRoomEvent(withDesc, 'room.updated', { conversation_id: 'c1', description: '' }, 'me').conversations[0].description).toBe('')
    // an event without the key leaves it alone
    expect(applyRoomEvent(withDesc, 'room.updated', { conversation_id: 'c1', title: 'T' }, 'me').conversations[0].description).toBe('hi')
  })

  it('adjusts member counts for other people joining and leaving', () => {
    expect(applyRoomEvent(list, 'room.member_joined', { conversation_id: 'c1', user_id: 'x' }, 'me').conversations[0].member_count).toBe(4)
    expect(applyRoomEvent(list, 'room.member_left', { conversation_id: 'c1', user_id: 'x' }, 'me').conversations[0].member_count).toBe(2)
    const single = [{ id: 'c1', member_count: 1 }]
    expect(applyRoomEvent(single, 'room.member_left', { conversation_id: 'c1', user_id: 'x' }, 'me').conversations[0].member_count).toBe(1)
  })

  it('drops the conversation when the current user is removed', () => {
    const result = applyRoomEvent(list, 'room.member_left', { conversation_id: 'c1', user_id: 'me' }, 'me')
    expect(result.removedSelf).toBe(true)
    expect(result.conversations.map((c) => c.id)).toEqual(['c2'])
  })

  it('asks for a reload when the current user is added to an unknown conversation', () => {
    expect(applyRoomEvent(list, 'room.member_joined', { conversation_id: 'new', user_id: 'me' }, 'me').needsReload).toBe(true)
    expect(applyRoomEvent(list, 'room.member_joined', { conversation_id: 'c1', user_id: 'me' }, 'me').needsReload).toBe(false)
  })

  it('ignores events without a conversation id and unknown types', () => {
    expect(applyRoomEvent(list, 'room.updated', {}, 'me').conversations).toBe(list)
    expect(applyRoomEvent(list, 'room.member_updated', { conversation_id: 'c1', user_id: 'x' }, 'me').conversations).toBe(list)
  })
})

describe('buildChatMenuItems', () => {
  const ids = (items) => items.map((item) => item.id)

  it('builds the group menu', () => {
    const items = buildChatMenuItems({ isGroup: true, isMuted: false, isArchived: false, isBlocked: false })
    expect(ids(items)).toEqual(['info', 'search', 'mute', 'starred', 'archive', 'exit'])
    expect(items[0].label).toBe('Group info')
    expect(items.at(-1)).toMatchObject({ label: 'Exit group', danger: true })
  })

  it('builds the DM menu with block/unblock and mute/archive toggles', () => {
    const items = buildChatMenuItems({ isGroup: false, isMuted: true, isArchived: true, isBlocked: true })
    expect(ids(items)).toEqual(['info', 'search', 'mute', 'starred', 'archive', 'block'])
    expect(items[0].label).toBe('Contact info')
    expect(items.find((item) => item.id === 'mute').label).toBe('Unmute notifications')
    expect(items.find((item) => item.id === 'archive').label).toBe('Unarchive chat')
    expect(items.at(-1).label).toBe('Unblock')
    expect(buildChatMenuItems({ isGroup: false, isBlocked: false }).at(-1).label).toBe('Block')
  })

  it('has no clear or delete entries (no backend endpoint)', () => {
    const all = [true, false].flatMap((isGroup) => buildChatMenuItems({ isGroup }))
    expect(all.some((item) => /clear|delete/i.test(item.label))).toBe(false)
  })
})
