import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useWebSocket } from '../useWebSocket'
import api from '../../services/api'
import e2ee from '../../services/e2ee'
import wsService from '../../services/websocket'

vi.mock('../../services/api', () => ({
  default: {
    refreshSession: vi.fn(),
    clearSession: vi.fn(),
    getConversations: vi.fn(),
    getConversation: vi.fn(),
  },
}))

vi.mock('../../services/e2ee', () => ({
  default: {
    initialize: vi.fn(),
    decryptMessage: vi.fn(),
    decryptMessages: vi.fn(),
    prepareAttachment: vi.fn(),
    getSecurityInfo: vi.fn(),
    encryptDMMessage: vi.fn(),
  },
}))

vi.mock('../../services/websocket', () => ({
  default: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    send: vi.fn(() => true),
    joinRoom: vi.fn(() => true),
    leaveRoom: vi.fn(() => true),
    on: vi.fn(),
  },
}))

const user = { id: 'user-me', username: 'me' }

describe('useWebSocket with E2EE', () => {
  let callbacks
  let unsubscribers

  beforeEach(() => {
    vi.clearAllMocks()
    callbacks = {}
    unsubscribers = []

    api.getConversations.mockResolvedValue({ conversations: [] })
    api.getConversation.mockResolvedValue({ id: 'conv-1', type: 'group', members: [] })
    e2ee.initialize.mockResolvedValue({ deviceId: 'device-me' })
    e2ee.decryptMessage.mockImplementation(async (message) => message)
    e2ee.decryptMessages.mockImplementation(async (messages) => messages)
    e2ee.encryptDMMessage.mockResolvedValue('TT1.encrypted-envelope')
    e2ee.prepareAttachment.mockImplementation(async (file) => ({ file, descriptor: { v: 1 } }))
    e2ee.getSecurityInfo.mockResolvedValue({ enabled: true })

    wsService.on.mockImplementation((event, callback) => {
      callbacks[event] = callback
      const unsubscribe = vi.fn()
      unsubscribers.push(unsubscribe)
      return unsubscribe
    })
  })

  it('initializes the device identity before connecting', async () => {
    const { result } = renderHook(() => useWebSocket('test-token', vi.fn(), user))

    await waitFor(() => expect(e2ee.initialize).toHaveBeenCalledWith(user))
    await waitFor(() => expect(wsService.connect).toHaveBeenCalledWith('test-token'))
    expect(result.current.encryptionReady).toBe(true)
  })

  it('decrypts realtime messages before exposing them', async () => {
    const onIncomingMessage = vi.fn()
    e2ee.decryptMessage.mockImplementation(async (message) => ({
      ...message,
      body_text: 'decrypted hello',
      is_encrypted: true,
      encryption_verified: true,
      client_message_id: 'client-1',
    }))
    const { result } = renderHook(() => useWebSocket('token', onIncomingMessage, user))

    act(() => callbacks['message.new']({
      id: 'msg-1',
      conversation_id: 'conv-1',
      sender_id: 'user-2',
      body_text: 'TT1.ciphertext',
      created_at: new Date().toISOString(),
      sender_username: 'bob',
    }))

    await waitFor(() => expect(result.current.messages['conv-1']).toHaveLength(1))
    expect(result.current.messages['conv-1'][0].body_text).toBe('decrypted hello')
    expect(onIncomingMessage).toHaveBeenCalledWith(expect.objectContaining({
      encryption_verified: true,
    }))
  })

  it('encrypts direct messages for recipient and sender devices', async () => {
    api.getConversation.mockResolvedValueOnce({
      id: 'conv-1',
      type: 'dm',
      other_user: { id: 'user-bob', username: 'bob' },
    })
    const { result } = renderHook(() => useWebSocket('token', vi.fn(), user))

    const tempId = await result.current.sendMessage(
      'conv-1',
      'secret hello',
      'attachment-1',
      { v: 1, key: 'private-media-key' },
    )

    expect(e2ee.encryptDMMessage).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      senderUserId: 'user-me',
      recipientUserId: 'user-bob',
      bodyText: 'secret hello',
      attachment: { v: 1, key: 'private-media-key' },
    })
    expect(wsService.send).toHaveBeenCalledWith('message.send', {
      conversation_id: 'conv-1',
      body_text: 'TT1.encrypted-envelope',
      attachment_id: 'attachment-1',
      temp_id: tempId,
    })
  })

  it('keeps group text on the legacy path but blocks encrypted group media', async () => {
    const { result } = renderHook(() => useWebSocket('token', vi.fn(), user))

    await result.current.sendMessage('conv-1', 'group hello')
    expect(e2ee.encryptDMMessage).not.toHaveBeenCalled()
    expect(wsService.send).toHaveBeenCalledWith('message.send', expect.objectContaining({
      body_text: 'group hello',
    }))
    await expect(result.current.sendMessage('conv-1', '', 'attachment-1', { v: 1 }))
      .rejects.toThrow(/group media/i)
  })

  it('rejects sends while the authenticated socket is offline', async () => {
    wsService.send.mockReturnValueOnce(false)
    const { result } = renderHook(() => useWebSocket('token', vi.fn(), user))
    await expect(result.current.sendMessage('conv-1', 'offline')).rejects.toThrow(/offline/i)
  })

  it('refreshes failed socket authentication and cleans up on unmount', async () => {
    api.refreshSession.mockResolvedValue({ access_token: 'fresh-token' })
    const { unmount } = renderHook(() => useWebSocket('expired-token', vi.fn(), user))

    await act(async () => callbacks['auth.failed']({ code: 'auth_failed' }))
    await waitFor(() => expect(wsService.connect).toHaveBeenCalledWith('fresh-token'))

    unmount()
    for (const unsubscribe of unsubscribers) expect(unsubscribe).toHaveBeenCalled()
    expect(wsService.disconnect).toHaveBeenCalledWith({ clearRooms: true })
  })
})
