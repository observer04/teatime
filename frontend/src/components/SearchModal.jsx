import { useCallback, useEffect, useState } from 'react'
import { LockKeyhole, Search, X } from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import api from '../services/api'
import { initialsFor, userDisplayName } from '../lib/conversationInfo'

function formatDate(value) {
  return new Date(value).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function Highlight({ children, query }) {
  const text = String(children || '')
  const needle = query.trim()
  if (needle.length < 2) return text

  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const expression = new RegExp(`(${escaped})`, 'gi')
  return text.split(expression).map((part, index) => (
    part.toLocaleLowerCase() === needle.toLocaleLowerCase()
      ? <mark key={`${part}-${index}`} className="rounded bg-primary/30 px-0.5 text-foreground">{part}</mark>
      : part
  ))
}

export default function SearchModal({
  isOpen,
  onClose,
  conversationId,
  onMessageClick,
  localMessages = null,
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const localEncryptedSearch = Array.isArray(localMessages)

  useEffect(() => {
    if (!isOpen) {
      setQuery('')
      setResults([])
      setError('')
    }
  }, [isOpen])

  const searchMessages = useCallback(async (rawQuery) => {
    const searchQuery = rawQuery.trim()
    if (searchQuery.length < 2) {
      setResults([])
      return
    }

    setLoading(true)
    setError('')
    try {
      if (localEncryptedSearch) {
        const needle = searchQuery.toLocaleLowerCase()
        setResults(localMessages.filter((message) => (
          String(message.body_text || message.content || '').toLocaleLowerCase().includes(needle)
        )))
        return
      }

      const data = conversationId
        ? await api.searchMessages(conversationId, searchQuery)
        : await api.searchAllMessages(searchQuery)
      setResults(data.messages || [])
    } catch (searchError) {
      setError(searchError.message || 'Search failed')
    } finally {
      setLoading(false)
    }
  }, [conversationId, localEncryptedSearch, localMessages])

  useEffect(() => {
    const timer = setTimeout(() => void searchMessages(query), 250)
    return () => clearTimeout(timer)
  }, [query, searchMessages])

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="mx-4 flex max-h-[80vh] w-full max-w-lg flex-col rounded-xl border border-border bg-card shadow-xl">
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <button onClick={onClose} className="rounded-lg p-1 hover:bg-secondary" type="button" aria-label="Close search">
            <X className="h-5 w-5" />
          </button>
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={conversationId ? 'Search in this chat...' : 'Search all messages...'}
              className="w-full rounded-lg bg-secondary py-2 pl-9 pr-4 text-sm outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-primary"
              autoFocus
            />
          </div>
        </div>

        {localEncryptedSearch && (
          <div className="flex items-center justify-center gap-1.5 border-b border-border px-4 py-2 text-xs text-muted-foreground">
            <LockKeyhole className="h-3.5 w-3.5" />
            Encrypted search runs only on messages loaded on this device
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {error && <div className="py-8 text-center text-destructive">{error}</div>}
          {loading && <div className="py-8 text-center text-muted-foreground">Searching...</div>}
          {!loading && query.trim().length < 2 && (
            <div className="py-8 text-center text-muted-foreground">Type at least 2 characters to search</div>
          )}
          {!loading && query.trim().length >= 2 && results.length === 0 && (
            <div className="py-8 text-center text-muted-foreground">No messages found</div>
          )}
          {!loading && results.length > 0 && (
            <div className="divide-y divide-border">
              {results.map((message) => (
                <button
                  key={message.id || message.client_message_id}
                  onClick={() => onMessageClick?.(message)}
                  className="flex w-full items-start gap-3 p-4 text-left hover:bg-secondary"
                  type="button"
                >
                  <Avatar className="h-10 w-10 flex-shrink-0">
                    <AvatarImage src={message.sender?.avatar_url} alt={userDisplayName(message.sender)} />
                    <AvatarFallback>{initialsFor(userDisplayName(message.sender))}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{userDisplayName(message.sender)}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(message.created_at)}</span>
                    </div>
                    <p className="mt-1 line-clamp-3 text-sm text-foreground">
                      <Highlight query={query}>{message.body_text || message.content}</Highlight>
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {results.length > 0 && (
          <div className="border-t border-border px-4 py-2 text-center text-xs text-muted-foreground">
            {results.length} result{results.length === 1 ? '' : 's'} found
          </div>
        )}
      </div>
    </div>
  )
}
