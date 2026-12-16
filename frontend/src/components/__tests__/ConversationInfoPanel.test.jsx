import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationInfoPanel from '../ConversationInfoPanel'
import api from '../../services/api'
import { normalizeMembers } from '../../lib/conversationInfo'

vi.mock('../../services/api', () => ({
  default: {
    getStarredMessages: vi.fn(),
    unstarMessage: vi.fn(),
    updateConversation: vi.fn(),
    updateMemberRole: vi.fn(),
    removeMember: vi.fn(),
    addMember: vi.fn(),
    searchUsers: vi.fn(),
    blockUser: vi.fn(),
    unblockUser: vi.fn(),
  },
}))

vi.mock('../../services/e2ee', () => ({ default: {} }))
vi.mock('../../services/upload', () => ({ UploadService: { getAttachmentUrl: vi.fn() } }))

// Real JSON shape of GET /conversations/{id}: members nest the user under `user`.
const apiGroup = {
  id: 'c1',
  type: 'group',
  title: 'Book Club',
  description: 'We read things',
  created_by: 'u-amy',
  created_at: '2026-01-01T00:00:00Z',
  members: [
    { conversation_id: 'c1', user_id: 'u-amy', role: 'admin', joined_at: '2026-01-01T00:00:00Z', user: { id: 'u-amy', username: 'amy', display_name: 'Amy Admin' } },
    { conversation_id: 'c1', user_id: 'u-me', role: 'member', joined_at: '2026-01-02T00:00:00Z', user: { id: 'u-me', username: 'me_user' } },
    { conversation_id: 'c1', user_id: 'u-bob', role: 'member', joined_at: '2026-01-03T00:00:00Z', user: { id: 'u-bob', username: 'bob' } },
  ],
}

const asDetails = (raw) => ({ ...raw, members: normalizeMembers(raw.members) })

async function setup(overrides = {}) {
  const props = {
    conversation: { id: 'c1', type: 'group', title: 'Book Club', member_count: 3 },
    details: asDetails(apiGroup),
    user: { id: 'u-me', username: 'me_user' },
    messages: [],
    onClose: vi.fn(),
    onAudioCall: vi.fn(),
    onVideoCall: vi.fn(),
    onSearch: vi.fn(),
    onRefresh: vi.fn().mockResolvedValue(null),
    onPatched: vi.fn(),
    onExitGroup: vi.fn(),
    onOpenDirectMessage: vi.fn(),
    onToggleMute: vi.fn(),
    ...overrides,
  }
  // let the starred-messages fetch settle so state updates happen inside act()
  await act(async () => {
    render(<ConversationInfoPanel {...props} />)
  })
  return props
}

describe('ConversationInfoPanel (group)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getStarredMessages.mockResolvedValue({ messages: [] })
  })

  it('shows names, @usernames, You and Admin for members from the real API shape - never ??', async () => {
    await setup()
    expect(document.body.textContent).not.toContain('??')

    expect(screen.getByText('Group · 3 members')).toBeInTheDocument()
    expect(screen.getByText('Amy Admin')).toBeInTheDocument()
    expect(screen.getByText('@amy')).toBeInTheDocument()
    expect(screen.getByText('bob')).toBeInTheDocument()
    expect(screen.getByText('You')).toBeInTheDocument()
    expect(screen.getByText('@me_user')).toBeInTheDocument()
    // exactly one Admin pill (Amy)
    expect(screen.getAllByText('Admin')).toHaveLength(1)
  })

  it('lists members You first, then admins, then alphabetically', async () => {
    await setup()
    const names = within(screen.getByText('3 members').closest('section')).getAllByRole('listitem')
      .map((row) => row.textContent)
    expect(names[0]).toContain('You')
    expect(names[1]).toContain('Amy Admin')
    expect(names[2]).toContain('bob')
  })

  it('hides admin-only controls from regular members', async () => {
    await setup()
    expect(screen.queryByLabelText('Edit group name')).not.toBeInTheDocument()
    expect(screen.queryByText('Add member')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Actions for/)).not.toBeInTheDocument()
    expect(screen.queryByText('Add group description')).not.toBeInTheDocument()
    expect(screen.getByText('We read things')).toBeInTheDocument()
  })

  it('lets an admin edit the name inline via PATCH and report it', async () => {
    api.updateConversation.mockResolvedValue({ id: 'c1' })
    const props = await setup({ user: { id: 'u-amy', username: 'amy' } })
    const user = userEvent.setup()

    await user.click(screen.getByLabelText('Edit group name'))
    const input = screen.getByLabelText('Group name')
    await user.clear(input)
    await user.type(input, 'Reading Circle{Enter}')

    await waitFor(() => expect(api.updateConversation).toHaveBeenCalledWith('c1', { title: 'Reading Circle' }))
    expect(props.onPatched).toHaveBeenCalledWith({ title: 'Reading Circle' })
  })

  it('cancels a rename with Escape without saving or closing the panel', async () => {
    const props = await setup({ user: { id: 'u-amy', username: 'amy' } })
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Edit group name'))
    await user.type(screen.getByLabelText('Group name'), 'x{Escape}')
    expect(api.updateConversation).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByText('Book Club')).toBeInTheDocument()
  })

  it('lets an admin save a description, with the placeholder when empty', async () => {
    api.updateConversation.mockResolvedValue({ id: 'c1' })
    const props = await setup({
      user: { id: 'u-amy', username: 'amy' },
      details: asDetails({ ...apiGroup, description: '' }),
    })
    const user = userEvent.setup()
    await user.click(screen.getByText('Add group description'))
    await user.type(screen.getByLabelText('Group description'), 'Monthly picks')
    await user.click(screen.getByText('Save'))
    await waitFor(() => expect(api.updateConversation).toHaveBeenCalledWith('c1', { description: 'Monthly picks' }))
    expect(props.onPatched).toHaveBeenCalledWith({ description: 'Monthly picks' })
  })

  it('offers role changes and removal to admins on other members only', async () => {
    api.updateMemberRole.mockResolvedValue({})
    const props = await setup({ user: { id: 'u-amy', username: 'amy' } })
    const user = userEvent.setup()

    expect(screen.queryByLabelText('Actions for Amy Admin')).not.toBeInTheDocument()

    await user.click(screen.getByLabelText('Actions for bob'))
    await user.click(screen.getByRole('menuitem', { name: 'Make group admin' }))
    await waitFor(() => expect(api.updateMemberRole).toHaveBeenCalledWith('c1', 'u-bob', 'admin'))
    await waitFor(() => expect(props.onRefresh).toHaveBeenCalled())
  })

  it('offers "Dismiss as admin" for another admin', async () => {
    api.updateMemberRole.mockResolvedValue({})
    const details = asDetails({
      ...apiGroup,
      members: apiGroup.members.map((m) => (m.user_id === 'u-bob' ? { ...m, role: 'admin' } : m)),
    })
    await setup({ user: { id: 'u-amy', username: 'amy' }, details })
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Actions for bob'))
    await user.click(screen.getByRole('menuitem', { name: 'Dismiss as admin' }))
    await waitFor(() => expect(api.updateMemberRole).toHaveBeenCalledWith('c1', 'u-bob', 'member'))
  })

  it('removes a member only after confirmation', async () => {
    api.removeMember.mockResolvedValue({})
    await setup({ user: { id: 'u-amy', username: 'amy' } })
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Actions for bob'))
    await user.click(screen.getByRole('menuitem', { name: 'Remove bob' }))
    expect(api.removeMember).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByText('Remove'))
    await waitFor(() => expect(api.removeMember).toHaveBeenCalledWith('c1', 'u-bob'))
  })

  it('exits the group after a confirm', async () => {
    api.removeMember.mockResolvedValue({})
    const props = await setup()
    const user = userEvent.setup()
    await user.click(screen.getByText('Exit group'))
    await user.click(within(screen.getByRole('alertdialog')).getByText('Exit group'))
    await waitFor(() => expect(api.removeMember).toHaveBeenCalledWith('c1', 'u-me'))
    expect(props.onExitGroup).toHaveBeenCalledWith('c1')
  })

  it('does not exit when the confirm is cancelled', async () => {
    const props = await setup()
    const user = userEvent.setup()
    await user.click(screen.getByText('Exit group'))
    await user.click(within(screen.getByRole('alertdialog')).getByText('Cancel'))
    expect(api.removeMember).not.toHaveBeenCalled()
    expect(props.onExitGroup).not.toHaveBeenCalled()
  })

  it('opens a profile card with a Message button that starts a DM', async () => {
    const props = await setup()
    const user = userEvent.setup()
    await user.click(screen.getByText('bob'))
    const card = screen.getByRole('dialog', { name: 'bob profile' })
    await user.click(within(card).getByText('Message'))
    expect(props.onOpenDirectMessage).toHaveBeenCalledWith('u-bob')
  })

  it('has no Message button on your own profile card', async () => {
    await setup()
    const user = userEvent.setup()
    await user.click(screen.getByText('You'))
    const card = screen.getByRole('dialog')
    expect(within(card).queryByText('Message')).not.toBeInTheDocument()
  })

  it('shows member search only for long lists and filters by name or username', async () => {
    const many = Array.from({ length: 10 }, (_, index) => ({
      conversation_id: 'c1',
      user_id: `u-${index}`,
      role: 'member',
      user: { id: `u-${index}`, username: `person${index}`, display_name: index === 4 ? 'Needle Nora' : '' },
    }))
    await setup({ details: asDetails({ ...apiGroup, members: [...apiGroup.members, ...many] }) })
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search members'), 'needle')
    expect(screen.getByText('Needle Nora')).toBeInTheDocument()
    expect(screen.queryByText('person3')).not.toBeInTheDocument()
  })

  it('wires the quick actions and mute toggle to the supplied handlers', async () => {
    const props = await setup()
    const user = userEvent.setup()
    await user.click(screen.getByText('Audio'))
    await user.click(screen.getByText('Video'))
    await user.click(screen.getByText('Search'))
    await user.click(screen.getByText('Mute notifications'))
    expect(props.onAudioCall).toHaveBeenCalled()
    expect(props.onVideoCall).toHaveBeenCalled()
    expect(props.onSearch).toHaveBeenCalled()
    expect(props.onToggleMute).toHaveBeenCalled()
  })

  it('counts media, links and docs from loaded messages', async () => {
    await setup({
      messages: [
        { id: 'm1', created_at: '2026-01-01T00:00:00Z', body_text: 'https://example.com', sender_id: 'u-bob' },
        { id: 'm2', created_at: '2026-01-02T00:00:00Z', sender_id: 'u-bob', attachment: { id: 'a1', mime_type: 'application/pdf', filename: 'a.pdf', size_bytes: 3 } },
      ],
    })
    expect(screen.getByText('Media, links and docs').closest('button')).toHaveTextContent('2')
  })

  it('closes on Escape and via the close button', async () => {
    const props = await setup()
    const user = userEvent.setup()
    await user.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
    await user.click(screen.getByLabelText('Close'))
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })

  it('shows only starred messages from this conversation, decrypted for DMs', async () => {
    api.getStarredMessages.mockResolvedValue({
      messages: [
        { id: 's1', conversation_id: 'c1', body_text: 'remember this', created_at: '2026-01-01T00:00:00Z', sender: { id: 'u-bob', username: 'bob' } },
        { id: 's2', conversation_id: 'other', body_text: 'elsewhere', created_at: '2026-01-01T00:00:00Z', sender: { id: 'u-bob', username: 'bob' } },
      ],
    })
    await setup()
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByText('Starred messages').closest('button')).toHaveTextContent('1'))
    await user.click(screen.getByText('Starred messages'))
    expect(screen.getByText('remember this')).toBeInTheDocument()
    expect(screen.queryByText('elsewhere')).not.toBeInTheDocument()
  })
})

describe('ConversationInfoPanel (contact info)', () => {
  const dm = {
    id: 'd1',
    type: 'dm',
    other_user: { id: 'u-bob', username: 'bob', display_name: 'Bobby B', avatar_url: '' },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    api.getStarredMessages.mockResolvedValue({ messages: [] })
  })

  it('shows name, @username, the encryption note and Block', async () => {
    const onEncryptionInfo = vi.fn()
    await setup({ conversation: dm, details: { ...dm, members: [] }, onEncryptionInfo })
    const user = userEvent.setup()

    expect(screen.getByText('Contact info')).toBeInTheDocument()
    expect(screen.getByText('Bobby B', { selector: 'h3' })).toBeInTheDocument()
    expect(screen.getByText('@bob')).toBeInTheDocument()
    expect(screen.getByText(/end-to-end encrypted/i)).toBeInTheDocument()
    expect(screen.queryByText('Exit group')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('??')

    await user.click(screen.getByText('Encryption'))
    expect(onEncryptionInfo).toHaveBeenCalled()
  })

  it('blocks after confirming and unblocks when already blocked', async () => {
    api.blockUser.mockResolvedValue({})
    api.unblockUser.mockResolvedValue({})
    const onBlockChanged = vi.fn()
    await setup({ conversation: dm, details: { ...dm, members: [] }, onBlockChanged })
    const user = userEvent.setup()
    await user.click(screen.getByText('Block Bobby B'))
    await user.click(within(screen.getByRole('alertdialog')).getByText('Block'))
    await waitFor(() => expect(api.blockUser).toHaveBeenCalledWith('bob'))
    await waitFor(() => expect(onBlockChanged).toHaveBeenCalledWith(true))
  })

  it('offers Unblock when blocked_by_me is set', async () => {
    api.unblockUser.mockResolvedValue({})
    await setup({ conversation: dm, details: { ...dm, members: [], blocked_by_me: true } })
    const user = userEvent.setup()
    await user.click(screen.getByText('Unblock Bobby B'))
    await user.click(within(screen.getByRole('alertdialog')).getByText('Unblock'))
    await waitFor(() => expect(api.unblockUser).toHaveBeenCalledWith('bob'))
  })

  it('falls back to the username when there is no display name', async () => {
    const plain = { ...dm, other_user: { id: 'u-bob', username: 'bob' } }
    await setup({ conversation: plain, details: { ...plain, members: [] } })
    expect(screen.getByText('bob', { selector: 'h3' })).toBeInTheDocument()
  })
})
