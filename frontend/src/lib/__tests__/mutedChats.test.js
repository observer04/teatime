import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  MUTED_STORAGE_KEY,
  isConversationMuted,
  readMutedIds,
  setConversationMuted,
  useMutedConversations,
} from '../mutedChats'

describe('muted conversations', () => {
  beforeEach(() => localStorage.clear())

  it('persists mute per conversation', () => {
    expect(isConversationMuted('a')).toBe(false)
    setConversationMuted('a', true)
    setConversationMuted('b', true)
    expect(readMutedIds().sort()).toEqual(['a', 'b'])
    setConversationMuted('a', false)
    expect(readMutedIds()).toEqual(['b'])
  })

  it('does not duplicate ids and survives corrupt storage', () => {
    setConversationMuted('a', true)
    setConversationMuted('a', true)
    expect(readMutedIds()).toEqual(['a'])
    localStorage.setItem(MUTED_STORAGE_KEY, '{not json')
    expect(readMutedIds()).toEqual([])
    localStorage.setItem(MUTED_STORAGE_KEY, '{"a":1}')
    expect(readMutedIds()).toEqual([])
  })

  it('hook reflects toggles', () => {
    const { result } = renderHook(() => useMutedConversations())
    expect(result.current.mutedIds.has('a')).toBe(false)
    act(() => result.current.toggleMuted('a'))
    expect(result.current.mutedIds.has('a')).toBe(true)
    act(() => result.current.toggleMuted('a'))
    expect(result.current.mutedIds.has('a')).toBe(false)
  })
})
