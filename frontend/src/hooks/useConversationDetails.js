import { useCallback, useEffect, useRef, useState } from 'react'
import api from '../services/api'
import wsService from '../services/websocket'
import { applyRoomEvent, normalizeMembers } from '../lib/conversationInfo'

const ROOM_EVENTS = ['room.updated', 'room.member_joined', 'room.member_left', 'room.member_updated']

/**
 * Full details (members with roles, description, blocked state) for one conversation,
 * kept fresh by WebSocket room events. The conversation list only carries a summary.
 */
export function useConversationDetails(conversationId) {
  const [details, setDetails] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const requestRef = useRef(0)
  const timerRef = useRef(null)

  const refresh = useCallback(async () => {
    if (!conversationId) return null
    const requestId = ++requestRef.current
    try {
      const data = await api.getConversation(conversationId)
      if (requestId !== requestRef.current) return null
      const next = { ...data, members: normalizeMembers(data.members) }
      setDetails(next)
      setError('')
      return next
    } catch (fetchError) {
      if (requestId === requestRef.current) setError(fetchError.message || 'Failed to load details')
      return null
    } finally {
      if (requestId === requestRef.current) setLoading(false)
    }
  }, [conversationId])

  useEffect(() => {
    requestRef.current += 1
    setDetails(null)
    setError('')
    if (!conversationId) {
      setLoading(false)
      return undefined
    }
    setLoading(true)
    void refresh()
    return undefined
  }, [conversationId, refresh])

  useEffect(() => {
    if (!conversationId) return undefined

    const schedule = (payload) => {
      if (payload?.conversation_id !== conversationId) return
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => void refresh(), 120)
    }
    const unsubscribers = ROOM_EVENTS.map((type) => wsService.on(type, schedule))
    return () => {
      clearTimeout(timerRef.current)
      unsubscribers.forEach((unsubscribe) => unsubscribe?.())
    }
  }, [conversationId, refresh])

  /** Patch the cached details optimistically (e.g. after a successful rename). */
  const patchDetails = useCallback((patch) => {
    setDetails((previous) => (previous ? { ...previous, ...patch } : previous))
  }, [])

  return { details, loading, error, refresh, patchDetails }
}

/**
 * Keep the sidebar conversation list in sync with room events (renames, description edits,
 * member count changes, being removed or added). `onRemovedSelf` fires when the signed-in
 * user is removed from a conversation; `onNeedsReload` when they were added to a new one.
 */
export function useConversationEvents({ userId, conversations, setConversations, onRemovedSelf, onNeedsReload }) {
  const conversationsRef = useRef(conversations)
  const callbacksRef = useRef({ onRemovedSelf, onNeedsReload })

  useEffect(() => {
    conversationsRef.current = conversations
  }, [conversations])

  useEffect(() => {
    callbacksRef.current = { onRemovedSelf, onNeedsReload }
  }, [onRemovedSelf, onNeedsReload])

  useEffect(() => {
    const types = ['room.updated', 'room.member_joined', 'room.member_left']
    const unsubscribers = types.map((type) => wsService.on(type, (payload) => {
      const outcome = applyRoomEvent(conversationsRef.current, type, payload, userId)
      if (outcome.conversations !== conversationsRef.current) {
        conversationsRef.current = outcome.conversations
        setConversations(outcome.conversations)
      }
      if (outcome.removedSelf) callbacksRef.current.onRemovedSelf?.(payload.conversation_id)
      if (outcome.needsReload) callbacksRef.current.onNeedsReload?.(payload.conversation_id)
    }))
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe?.())
  }, [userId, setConversations])
}
