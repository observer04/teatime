import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useConversationDetails, useConversationEvents } from '../useConversationDetails'
import api from '../../services/api'
import wsService from '../../services/websocket'

vi.mock('../../services/api', () => ({ default: { getConversation: vi.fn() } }))
vi.mock('../../services/websocket', () => ({ default: { on: vi.fn() } }))

const apiResponse = (title = 'Group') => ({
  id: 'c1',
  type: 'group',
  title,
  members: [
    { conversation_id: 'c1', user_id: 'u1', role: 'admin', user: { id: 'u1', username: 'amy', display_name: 'Amy' } },
  ],
})

describe('useConversationDetails', () => {
  let handlers

  beforeEach(() => {
    vi.clearAllMocks()
    handlers = {}
    wsService.on.mockImplementation((type, callback) => {
      handlers[type] = callback
      return () => delete handlers[type]
    })
    api.getConversation.mockResolvedValue(apiResponse())
  })

  it('loads details and flattens members', async () => {
    const { result } = renderHook(() => useConversationDetails('c1'))
    await waitFor(() => expect(result.current.details).not.toBeNull())
    expect(result.current.details.members[0]).toMatchObject({ id: 'u1', name: 'Amy', isAdmin: true })
  })

  it.each(['room.updated', 'room.member_joined', 'room.member_left', 'room.member_updated'])(
    'refetches on %s for this conversation only',
    async (eventType) => {
      const { result } = renderHook(() => useConversationDetails('c1'))
      await waitFor(() => expect(result.current.details).not.toBeNull())
      expect(api.getConversation).toHaveBeenCalledTimes(1)

      api.getConversation.mockResolvedValue(apiResponse('Renamed'))
      act(() => handlers[eventType]({ conversation_id: 'other' }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(api.getConversation).toHaveBeenCalledTimes(1)

      act(() => handlers[eventType]({ conversation_id: 'c1' }))
      await waitFor(() => expect(result.current.details.title).toBe('Renamed'))
      expect(api.getConversation).toHaveBeenCalledTimes(2)
    },
  )

  it('does nothing without a conversation id and clears when it changes', async () => {
    const { result, rerender } = renderHook(({ id }) => useConversationDetails(id), { initialProps: { id: null } })
    expect(api.getConversation).not.toHaveBeenCalled()
    expect(result.current.details).toBeNull()

    rerender({ id: 'c1' })
    await waitFor(() => expect(result.current.details).not.toBeNull())
    rerender({ id: null })
    await waitFor(() => expect(result.current.details).toBeNull())
  })

  it('reports fetch errors', async () => {
    api.getConversation.mockRejectedValue(new Error('boom'))
    const { result } = renderHook(() => useConversationDetails('c1'))
    await waitFor(() => expect(result.current.error).toBe('boom'))
  })
})

describe('useConversationEvents', () => {
  it('updates the list and reports removal of the current user', () => {
    const handlers = {}
    wsService.on.mockImplementation((type, callback) => {
      handlers[type] = callback
      return () => {}
    })
    const setConversations = vi.fn()
    const onRemovedSelf = vi.fn()
    const conversations = [{ id: 'c1', title: 'A', member_count: 3 }]

    renderHook(() => useConversationEvents({ userId: 'me', conversations, setConversations, onRemovedSelf }))

    act(() => handlers['room.updated']({ conversation_id: 'c1', title: 'B' }))
    expect(setConversations).toHaveBeenLastCalledWith([{ id: 'c1', title: 'B', member_count: 3 }])

    act(() => handlers['room.member_left']({ conversation_id: 'c1', user_id: 'me' }))
    expect(setConversations).toHaveBeenLastCalledWith([])
    expect(onRemovedSelf).toHaveBeenCalledWith('c1')
  })
})
