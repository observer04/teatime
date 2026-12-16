import { useState } from "react"
import { Search, MoreVertical, SquarePlus, Users, Star, BookOpen, LogOut, ImageIcon, MessageSquarePlus, Archive, ArchiveRestore, BellOff } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { avatarGradient, initialsFor, userDisplayName } from "../lib/conversationInfo"

export function GlassChatSidebar({ activeChat, onChatSelect, conversations = [], onLogout, onNewGroup, onNewChat, onOpenStarred, onMarkAllRead, isMobile = false, isArchiveView = false, onArchive, onUnarchive, mutedIds }) {
  const [activeFilter, setActiveFilter] = useState("All")
  const [searchQuery, setSearchQuery] = useState("")
  const [showMenu, setShowMenu] = useState(false)
  const [contextMenu, setContextMenu] = useState({ show: false, x: 0, y: 0, conversationId: null })

  const filterTabs = ["All", "Unread", "Groups"]

  const filteredConversations = conversations.filter(conv => {
    if (searchQuery) {
      const searchLower = searchQuery.toLowerCase()
      return (conv.title?.toLowerCase().includes(searchLower) ||
              conv.other_user?.username?.toLowerCase().includes(searchLower) ||
              conv.other_user?.display_name?.toLowerCase().includes(searchLower))
    }
    
    if (activeFilter === "Groups") {
      return conv.type === 'group'
    }
    if (activeFilter === "Unread") {
      return conv.unread_count > 0
    }
    return true
  })

  const formatTime = (dateString) => {
    if (!dateString) return ''
    const date = new Date(dateString)
    const now = new Date()
    const diffMs = now - date
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
    
    if (diffDays === 0) {
      return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
    } else if (diffDays === 1) {
      return 'Yesterday'
    } else if (diffDays < 7) {
      return date.toLocaleDateString('en-US', { weekday: 'short' })
    } else {
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    }
  }

  return (
    <aside className={`${isMobile ? 'w-full' : 'w-80'} h-full flex flex-col bg-card border-r border-border`}>
      <div className="px-4 py-3 flex items-center justify-between">
        <h1 className="text-xl font-semibold text-foreground">{isArchiveView ? "Archived" : "Chats"}</h1>
        <div className="flex items-center gap-1">
          <button 
            onClick={onNewChat}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
            aria-label="New chat"
            title="Start new chat"
          >
            <MessageSquarePlus className="w-5 h-5" />
          </button>
          <button 
            onClick={onNewGroup}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
            aria-label="New group"
            title="Create group"
          >
            <SquarePlus className="w-5 h-5" />
          </button>
          
          <div className="relative">
            <button 
              onClick={() => setShowMenu(!showMenu)}
              className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
              aria-label="More options"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            
            {showMenu && (
              <div className="absolute right-0 mt-2 w-52 bg-card border border-border rounded-lg shadow-lg z-50">
                <button onClick={() => { onNewGroup(); setShowMenu(false); }} className="w-full flex items-center gap-3 px-4 py-2 hover:bg-secondary text-left">
                  <Users className="w-4 h-4" />
                  <span>New group</span>
                </button>
                <button onClick={() => { onOpenStarred?.(); setShowMenu(false); }} className="w-full flex items-center gap-3 px-4 py-2 hover:bg-secondary text-left">
                  <Star className="w-4 h-4" />
                  <span>Starred messages</span>
                </button>
                <button onClick={() => { onMarkAllRead?.(); setShowMenu(false); }} className="w-full flex items-center gap-3 px-4 py-2 hover:bg-secondary text-left">
                  <BookOpen className="w-4 h-4" />
                  <span>Mark all as read</span>
                </button>
                <div className="border-t border-border my-1"></div>
                <button onClick={() => { onLogout(); setShowMenu(false); }} className="w-full flex items-center gap-3 px-4 py-2 hover:bg-secondary text-left text-destructive">
                  <LogOut className="w-4 h-4" />
                  <span>Log out</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      
      <div className="px-4 pb-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats"
            className="w-full pl-9 pr-4 py-2 bg-secondary rounded-lg text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary text-foreground"
          />
        </div>
      </div>

      <div className="px-4 pb-3 flex flex-wrap gap-2">
        {filterTabs.map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveFilter(tab)}
            className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
              activeFilter === tab
                ? "bg-primary/20 text-primary"
                : "bg-secondary text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto">
        {filteredConversations.map((conv) => {
          const displayName = conv.type === 'group' 
            ? (conv.title || 'Group')
            : userDisplayName(conv.other_user)
          const avatar = conv.type === 'group' 
            ? conv.avatar_url 
            : conv.other_user?.avatar_url
          
          return (
            <button
              key={conv.id}
              onClick={() => onChatSelect(conv.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({
                  show: true,
                  x: e.clientX,
                  y: e.clientY,
                  conversationId: conv.id
                });
              }}
              className={`w-full flex items-center gap-3 px-4 py-3 transition-colors text-left ${
                activeChat === conv.id ? "bg-primary/10" : "hover:bg-secondary"
              }`}
            >
              <Avatar className="w-12 h-12 flex-shrink-0">
                <AvatarImage src={avatar || "/placeholder.svg"} alt={displayName} />
                <AvatarFallback
                  className="text-white font-medium"
                  style={{ background: avatarGradient(conv.id) }}
                >
                  {initialsFor(displayName)}
                </AvatarFallback>
              </Avatar>
              
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground truncate">{displayName}</span>
                  <span className={`text-xs flex-shrink-0 ${
                    conv.unread_count > 0 ? "text-primary" : "text-muted-foreground"
                  }`}>
                    {formatTime(conv.last_message?.created_at || conv.updated_at)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 mt-0.5">
                  <div className="flex items-center gap-1 min-w-0">
                    {conv.last_message && (
                      <span className="text-sm text-muted-foreground truncate flex items-center gap-1">
                        {conv.last_message.attachment_id && !conv.last_message.body_text && (
                          <>
                            <ImageIcon className="w-3 h-3" />
                            <span>Photo</span>
                          </>
                        )}
                        {conv.last_message.body_text && conv.last_message.body_text}
                        {!conv.last_message.body_text && !conv.last_message.attachment_id && "Message"}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {mutedIds?.has(conv.id) && <BellOff className="w-3.5 h-3.5 text-muted-foreground" aria-label="Muted" />}
                    {conv.unread_count > 0 && (
                      <span className={`min-w-[20px] h-5 flex items-center justify-center px-1.5 text-xs font-medium rounded-full ${
                        mutedIds?.has(conv.id) ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground"
                      }`}>
                        {conv.unread_count}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </button>
          )
        })}
      </div>

      {/* Context Menu for Archive/Unarchive */}
      {contextMenu.show && (
        <>
          {/* Click overlay to close menu */}
          <div 
            className="fixed inset-0 z-40" 
            onClick={() => setContextMenu({ show: false, x: 0, y: 0, conversationId: null })}
          />
          <div 
            className="fixed z-50 bg-card border border-border rounded-lg shadow-lg py-1 min-w-[160px]"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {isArchiveView ? (
              <button 
                onClick={() => {
                  onUnarchive?.(contextMenu.conversationId);
                  setContextMenu({ show: false, x: 0, y: 0, conversationId: null });
                }}
                className="w-full flex items-center gap-3 px-4 py-2 hover:bg-secondary text-left text-foreground"
              >
                <ArchiveRestore className="w-4 h-4" />
                <span>Unarchive</span>
              </button>
            ) : (
              <button 
                onClick={() => {
                  onArchive?.(contextMenu.conversationId);
                  setContextMenu({ show: false, x: 0, y: 0, conversationId: null });
                }}
                className="w-full flex items-center gap-3 px-4 py-2 hover:bg-secondary text-left text-foreground"
              >
                <Archive className="w-4 h-4" />
                <span>Archive</span>
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  )
}
