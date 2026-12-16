import { useCallback, useEffect, useId, useRef, useState } from "react"
import {
  Archive,
  ArchiveRestore,
  Ban,
  Bell,
  BellOff,
  Info,
  LogOut,
  MoreVertical,
  Search,
  Star,
} from "lucide-react"

const ICONS = {
  info: Info,
  search: Search,
  mute: BellOff,
  unmute: Bell,
  starred: Star,
  archive: Archive,
  unarchive: ArchiveRestore,
  exit: LogOut,
  block: Ban,
}

function iconFor(item) {
  if (item.id === "mute") return item.label.startsWith("Unmute") ? ICONS.unmute : ICONS.mute
  if (item.id === "archive") return item.label.startsWith("Unarchive") ? ICONS.unarchive : ICONS.archive
  return ICONS[item.id] || Info
}

/**
 * The ⋮ dropdown in the chat header. `items` is the descriptor list from buildChatMenuItems,
 * `onSelect(id)` runs the chosen action. Closes on outside click, Escape and Tab; arrow keys,
 * Home and End move between entries.
 */
export function ChatHeaderMenu({ items, onSelect }) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef(null)
  const menuRef = useRef(null)
  const menuId = useId()

  const close = useCallback((restoreFocus = false) => {
    setOpen(false)
    if (restoreFocus) buttonRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!open) return undefined

    const handlePointerDown = (event) => {
      if (menuRef.current?.contains(event.target) || buttonRef.current?.contains(event.target)) return
      close()
    }
    const handleEscape = (event) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation() // capture phase: keeps the info panel's own Escape handler from also firing
      close(true)
    }
    document.addEventListener("mousedown", handlePointerDown)
    document.addEventListener("touchstart", handlePointerDown)
    document.addEventListener("keydown", handleEscape, true)

    const frame = requestAnimationFrame(() => {
      menuRef.current?.querySelector('[role="menuitem"]')?.focus()
    })

    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("mousedown", handlePointerDown)
      document.removeEventListener("touchstart", handlePointerDown)
      document.removeEventListener("keydown", handleEscape, true)
    }
  }, [open, close])

  const handleMenuKeyDown = (event) => {
    const entries = [...(menuRef.current?.querySelectorAll('[role="menuitem"]') || [])]
    const index = entries.indexOf(document.activeElement)

    switch (event.key) {
      case "Tab":
        close()
        break
      case "ArrowDown":
        event.preventDefault()
        entries[(index + 1) % entries.length]?.focus()
        break
      case "ArrowUp":
        event.preventDefault()
        entries[(index - 1 + entries.length) % entries.length]?.focus()
        break
      case "Home":
        event.preventDefault()
        entries[0]?.focus()
        break
      case "End":
        event.preventDefault()
        entries[entries.length - 1]?.focus()
        break
      default:
    }
  }

  const handleButtonKeyDown = (event) => {
    if (event.key === "ArrowDown" && !open) {
      event.preventDefault()
      setOpen(true)
    }
  }

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={handleButtonKeyDown}
        className={`p-2 rounded-lg transition-colors ${
          open ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-secondary"
        }`}
        aria-label="More options"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        type="button"
      >
        <MoreVertical className="w-5 h-5" />
      </button>

      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Chat options"
          onKeyDown={handleMenuKeyDown}
          className="absolute right-0 top-full mt-1 z-50 w-60 py-1 rounded-xl border border-border bg-popover/95 backdrop-blur-md shadow-xl"
        >
          {items.map((item) => {
            const Icon = iconFor(item)
            return (
              <div key={item.id}>
                {item.separated && <div className="my-1 border-t border-border" role="separator" />}
                <button
                  role="menuitem"
                  type="button"
                  tabIndex={-1}
                  onClick={() => {
                    close()
                    onSelect(item.id)
                  }}
                  className={`w-full flex items-center gap-3 px-4 py-2.5 text-sm text-left transition-colors hover:bg-secondary focus:bg-secondary focus:outline-none ${
                    item.danger ? "text-destructive" : "text-foreground"
                  }`}
                >
                  <Icon className={`w-4 h-4 ${item.danger ? "" : "text-muted-foreground"}`} />
                  <span>{item.label}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
