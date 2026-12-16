import { useCallback, useEffect, useState } from 'react'

// Per-conversation mute is client-side only: the preferences API has no per-chat field,
// so it lives in localStorage on this device.
export const MUTED_STORAGE_KEY = 'teatime:muted-conversations'
const CHANGE_EVENT = 'teatime:muted-conversations-changed'

export function readMutedIds() {
  try {
    const parsed = JSON.parse(localStorage.getItem(MUTED_STORAGE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function writeMutedIds(ids) {
  try {
    localStorage.setItem(MUTED_STORAGE_KEY, JSON.stringify([...new Set(ids)]))
  } catch {
    // storage unavailable (private mode / quota): mute just won't persist
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT))
}

export function isConversationMuted(conversationId) {
  return readMutedIds().includes(conversationId)
}

export function setConversationMuted(conversationId, muted) {
  const ids = readMutedIds().filter((id) => id !== conversationId)
  if (muted) ids.push(conversationId)
  writeMutedIds(ids)
}

/** React hook returning the set of muted conversation ids and a toggle. */
export function useMutedConversations() {
  const [mutedIds, setMutedIds] = useState(() => new Set(readMutedIds()))

  useEffect(() => {
    const sync = () => setMutedIds(new Set(readMutedIds()))
    window.addEventListener(CHANGE_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const toggleMuted = useCallback((conversationId) => {
    setConversationMuted(conversationId, !isConversationMuted(conversationId))
  }, [])

  return { mutedIds, toggleMuted }
}
