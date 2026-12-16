import React from 'react';
import { IconSidebar } from './IconSidebar';
import { GlassChatSidebar } from './GlassChatSidebar';
import { GlassChatHeader } from './GlassChatHeader';
import { GlassChatMessages } from './GlassChatMessages';
import { GlassMessageInput } from './GlassMessageInput';

const NewGroupModal = React.lazy(() => import('./NewGroupModal'));
const NewChatModal = React.lazy(() => import('./NewChatModal'));
const StarredMessagesModal = React.lazy(() => import('./StarredMessagesModal'));
const SearchModal = React.lazy(() => import('./SearchModal'));
const MembersPanel = React.lazy(() => import('./MembersPanel'));
const VideoCallModal = React.lazy(() => import('./VideoCallModal'));
const IncomingCallModal = React.lazy(() => import('./IncomingCallModal'));
const ProfileModal = React.lazy(() => import('./ProfileModal'));

import { CallsTab } from './CallsTab';
import api from '../services/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useWebRTC } from '../hooks/useWebRTC';

function useIsMobile(breakpoint = 768) {
  const [isMobile, setIsMobile] = React.useState(window.innerWidth < breakpoint);

  React.useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < breakpoint);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [breakpoint]);

  return isMobile;
}

function mergeMessageCollections(history, realtime) {
  const byKey = new Map();
  for (const message of [...history, ...realtime]) {
    const key = message.id || message.client_message_id || message.temp_id;
    if (!key) continue;
    byKey.set(key, { ...(byKey.get(key) || {}), ...message });
  }
  return [...byKey.values()].sort((left, right) => (
    new Date(left.created_at || 0).getTime() - new Date(right.created_at || 0).getTime()
  ));
}

export default function GlassmorphismChatLayout({ user, token, onLogout }) {
  const [activeTab, setActiveTab] = React.useState('chats');
  const [conversations, setConversations] = React.useState([]);
  const [currentConversation, setCurrentConversation] = React.useState(null);
  const [_loading, setLoading] = React.useState(true);
  const [showNewGroupModal, setShowNewGroupModal] = React.useState(false);
  const [showNewChatModal, setShowNewChatModal] = React.useState(false);
  const [showStarredModal, setShowStarredModal] = React.useState(false);
  const [showSearchModal, setShowSearchModal] = React.useState(false);
  const [showArchivedChats, setShowArchivedChats] = React.useState(false);
  const [archivedConversations, setArchivedConversations] = React.useState([]);
  const [showMembersPanel, setShowMembersPanel] = React.useState(false);
  const [showMobileChat, setShowMobileChat] = React.useState(false);
  const [showProfileModal, setShowProfileModal] = React.useState(false);
  const [currentUser, setCurrentUser] = React.useState(user);
  const [encryptionInfo, setEncryptionInfo] = React.useState(null);

  const isMobile = useIsMobile();

  const handleIncomingMessage = React.useCallback((message) => {
    setConversations((previous) => previous.map((conversation) => {
      if (conversation.id !== message.conversation_id) return conversation;

      const isCurrentChat = currentConversation?.id === message.conversation_id;
      if (isCurrentChat) {
        api.markConversationRead(message.conversation_id, message.id).catch(console.error);
      }

      return {
        ...conversation,
        last_message: message,
        unread_count: isCurrentChat ? 0 : (conversation.unread_count || 0) + 1,
        updated_at: message.created_at,
      };
    }));
  }, [currentConversation]);

  const {
    isConnected,
    messages,
    setMessages,
    sendMessage,
    decryptMessages,
    prepareEncryptedAttachment,
    getSecurityInfo,
    encryptionReady,
    encryptionError,
    joinRoom,
  } = useWebSocket(token, handleIncomingMessage, user);

  const {
    isInCall,
    callState,
    localStream,
    remoteStreams,
    isMuted,
    isVideoOff,
    participants,
    incomingCall,
    error: webrtcError,
    joinCall,
    leaveCall,
    toggleMute,
    toggleVideo,
    isScreenSharing,
    screenStream,
    canScreenShare,
    toggleScreenShare,
    acceptCall,
    declineCall,
  } = useWebRTC(user.id);

  const [showVideoCall, setShowVideoCall] = React.useState(false);

  React.useEffect(() => {
    if (webrtcError) alert(`Call Error: ${webrtcError}`);
  }, [webrtcError]);

  React.useEffect(() => {
    if ((callState === 'idle' || callState === 'ended') && showVideoCall) {
      setShowVideoCall(false);
    }
  }, [callState, showVideoCall]);

  const hydrateConversationPreviews = React.useCallback(async (items) => Promise.all(
    (items || []).map(async (conversation) => {
      if (!conversation.last_message) return conversation;
      const [lastMessage] = await decryptMessages([conversation.last_message]);
      return { ...conversation, last_message: lastMessage };
    }),
  ), [decryptMessages]);

  const loadConversations = React.useCallback(async () => {
    try {
      const data = await api.getConversations();
      setConversations(await hydrateConversationPreviews(data.conversations || []));
    } catch (error) {
      console.error('Failed to load conversations:', error);
    } finally {
      setLoading(false);
    }
  }, [hydrateConversationPreviews]);

  React.useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  React.useEffect(() => {
    let cancelled = false;

    const loadEncryptionInfo = async () => {
      if (!currentConversation || currentConversation.type !== 'dm') {
        setEncryptionInfo(null);
        return;
      }
      if (encryptionError) {
        setEncryptionInfo({ enabled: false, error: encryptionError.message || 'Encryption unavailable' });
        return;
      }
      if (!encryptionReady) {
        setEncryptionInfo({ enabled: false, loading: true });
        return;
      }

      const peerID = currentConversation.other_user?.id;
      if (!peerID) {
        setEncryptionInfo({ enabled: false, error: 'Recipient identity unavailable' });
        return;
      }

      try {
        const info = await getSecurityInfo(peerID);
        if (!cancelled) setEncryptionInfo(info);
      } catch (error) {
        if (!cancelled) setEncryptionInfo({ enabled: false, error: error.message });
      }
    };

    void loadEncryptionInfo();
    return () => {
      cancelled = true;
    };
  }, [currentConversation, encryptionError, encryptionReady, getSecurityInfo]);

  const handleChatSelect = async (chatId) => {
    const conversation = conversations.find((item) => item.id === chatId)
      || archivedConversations.find((item) => item.id === chatId);
    if (!conversation) return;

    setCurrentConversation(conversation);
    setConversations((previous) => previous.map((item) => (
      item.id === chatId ? { ...item, unread_count: 0 } : item
    )));
    api.markConversationRead(chatId).catch(console.error);
    joinRoom(conversation.id);
    if (isMobile) setShowMobileChat(true);

    try {
      const data = await api.getMessages(conversation.id);
      const decryptedHistory = await decryptMessages((data.messages || []).reverse());
      setMessages((previous) => ({
        ...previous,
        [conversation.id]: mergeMessageCollections(
          decryptedHistory,
          previous[conversation.id] || [],
        ),
      }));
    } catch (error) {
      console.error('Failed to load messages:', error);
    }
  };

  const handleSendMessage = async (content, attachmentId = null, encryptedAttachment = null) => {
    if (!currentConversation) return;

    try {
      await sendMessage(currentConversation.id, content, attachmentId, encryptedAttachment);
    } catch (error) {
      console.error('Failed to send message:', error);
      throw error;
    }
  };

  const handleNewGroup = () => setShowNewGroupModal(true);
  const handleNewChat = () => setShowNewChatModal(true);

  const handleChatStarted = (conversation) => {
    if (!conversations.some((item) => item.id === conversation.id)) {
      setConversations((previous) => [conversation, ...previous]);
    }
    setCurrentConversation(conversation);
    joinRoom(conversation.id);
    setShowNewChatModal(false);
  };

  const handleGroupCreated = (conversation) => {
    setConversations((previous) => [conversation, ...previous]);
    setCurrentConversation(conversation);
    joinRoom(conversation.id);
    setShowNewGroupModal(false);
  };

  const handleStarredMessageClick = (message) => {
    const conversation = conversations.find((item) => item.id === message.conversation_id);
    if (conversation) void handleChatSelect(conversation.id);
    setShowStarredModal(false);
  };

  const handleSearchMessageClick = (message) => {
    const conversation = conversations.find((item) => item.id === message.conversation_id);
    if (conversation) void handleChatSelect(conversation.id);
    setShowSearchModal(false);
  };

  const handleMarkAllRead = async () => {
    try {
      await api.markAllConversationsRead();
      await loadConversations();
    } catch (error) {
      console.error('Failed to mark all as read:', error);
    }
  };

  const loadArchivedConversations = async () => {
    try {
      const data = await api.getArchivedConversations();
      setArchivedConversations(await hydrateConversationPreviews(data.conversations || []));
    } catch (error) {
      console.error('Failed to load archived conversations:', error);
    }
  };

  const handleOpenArchived = async () => {
    await loadArchivedConversations();
    setShowArchivedChats(true);
  };

  const handleArchiveConversation = async (conversationId) => {
    try {
      await api.archiveConversation(conversationId);
      const conversation = conversations.find((item) => item.id === conversationId);
      if (conversation) {
        setConversations((previous) => previous.filter((item) => item.id !== conversationId));
        setArchivedConversations((previous) => [conversation, ...previous]);
      }
      if (currentConversation?.id === conversationId) setCurrentConversation(null);
    } catch (error) {
      console.error('Failed to archive conversation:', error);
    }
  };

  const handleUnarchiveConversation = async (conversationId) => {
    try {
      await api.unarchiveConversation(conversationId);
      const conversation = archivedConversations.find((item) => item.id === conversationId);
      if (conversation) {
        setArchivedConversations((previous) => previous.filter((item) => item.id !== conversationId));
        setConversations((previous) => [conversation, ...previous]);
      }
    } catch (error) {
      console.error('Failed to unarchive conversation:', error);
    }
  };

  const handleStartVideoCall = async () => {
    if (!currentConversation) return;
    try {
      await joinCall(currentConversation.id, true);
      setShowVideoCall(true);
    } catch (error) {
      console.error('Failed to start video call:', error);
    }
  };

  const handleStartAudioCall = async () => {
    if (!currentConversation) return;
    try {
      await joinCall(currentConversation.id, false);
      setShowVideoCall(true);
    } catch (error) {
      console.error('Failed to start audio call:', error);
    }
  };

  const handleEndVideoCall = () => {
    leaveCall();
    setShowVideoCall(false);
  };

  const handleEncryptionInfo = async () => {
    if (!currentConversation?.other_user?.id) return;
    try {
      const info = await getSecurityInfo(currentConversation.other_user.id);
      setEncryptionInfo(info);
      const peerFingerprints = info.peerDevices.length > 0
        ? info.peerDevices.map((device) => `${device.name}\n${device.fingerprint.match(/.{1,4}/g)?.join(' ')}`).join('\n\n')
        : 'No linked encrypted devices';
      alert([
        `${info.protocol}`,
        '',
        'Your device fingerprint:',
        info.localFingerprint.match(/.{1,4}/g)?.join(' '),
        '',
        'Contact devices:',
        peerFingerprints,
        '',
        'These keys are trusted on first use. Manual QR verification is not implemented yet.',
      ].join('\n'));
    } catch (error) {
      alert(error.message || 'Encryption information is unavailable.');
    }
  };

  const currentMessages = currentConversation?.id
    ? (messages[currentConversation.id] || [])
    : [];

  const transformedMessages = currentMessages.map((message) => {
    const encryptedAttachment = message.e2ee_attachment;
    return {
      id: message.id,
      clientMessageId: message.client_message_id,
      sender: {
        id: message.user_id || message.sender_id,
        name: message.username || message.sender?.username || 'Unknown',
        avatar: message.avatar_url,
      },
      content: message.body_text || message.content,
      timestamp: new Date(message.created_at),
      isOwn: (message.user_id || message.sender_id) === user.id,
      receiptStatus: message.receipt_status || 'sent',
      isEncrypted: Boolean(message.is_encrypted),
      encryptionVerified: Boolean(message.encryption_verified),
      attachment: message.attachment ? {
        id: message.attachment.id,
        mime_type: encryptedAttachment?.mime_type || message.attachment.mime_type,
        filename: encryptedAttachment?.filename || message.attachment.filename,
        size_bytes: encryptedAttachment?.size_bytes || message.attachment.size_bytes,
        encrypted_media: encryptedAttachment || null,
      } : null,
    };
  });

  const currentChat = currentConversation
    ? {
        name: currentConversation.type === 'group'
          ? currentConversation.title
          : (currentConversation.other_user?.display_name || currentConversation.other_user?.username || 'Unknown'),
        status: null,
        avatar: currentConversation.type === 'group'
          ? currentConversation.avatar_url
          : currentConversation.other_user?.avatar_url,
        isChannel: currentConversation.type === 'group',
        memberCount: currentConversation.member_count,
      }
    : null;

  const handleMobileBack = () => setShowMobileChat(false);
  const isEncryptedDM = currentConversation?.type === 'dm';
  const encryptedComposerReady = !isEncryptedDM || (encryptionReady && encryptionInfo?.enabled);
  const composerDisabledReason = !isConnected
    ? 'Connecting to TeaTime…'
    : isEncryptedDM && encryptionError
      ? (encryptionError.message || 'Encrypted messaging is unavailable on this device')
      : isEncryptedDM && !encryptionReady
        ? 'Preparing this device for encrypted messaging…'
        : isEncryptedDM && !encryptionInfo?.enabled
          ? 'Waiting for this contact to link an encrypted TeaTime device'
          : '';

  return (
    <div className="flex h-screen bg-background overflow-hidden">
      <div className={`${isMobile && showMobileChat ? 'hidden' : 'flex'}`}>
        <IconSidebar
          activeTab={showArchivedChats ? 'archived' : activeTab}
          onTabChange={(tab) => {
            if (tab === 'archived') {
              void handleOpenArchived();
            } else {
              setShowArchivedChats(false);
              setActiveTab(tab);
            }
          }}
          currentUser={currentUser}
          onOpenStarred={() => setShowStarredModal(true)}
          onOpenSearch={() => setShowSearchModal(true)}
          onOpenProfile={() => setShowProfileModal(true)}
        />
      </div>

      <div className={`${isMobile && showMobileChat ? 'hidden' : 'flex'} ${isMobile ? 'flex-1' : ''}`}>
        {activeTab === 'calls' ? (
          <div className="w-80 border-r border-border">
            <CallsTab
              currentUserId={user.id}
              onStartCall={(conversationId, _callType) => {
                const conversation = conversations.find((item) => item.id === conversationId);
                if (conversation) {
                  setCurrentConversation(conversation);
                  void handleStartVideoCall();
                }
              }}
            />
          </div>
        ) : (
          <GlassChatSidebar
            activeChat={currentConversation?.id || ''}
            onChatSelect={handleChatSelect}
            conversations={showArchivedChats ? archivedConversations : conversations}
            onLogout={onLogout}
            onNewGroup={handleNewGroup}
            onNewChat={handleNewChat}
            onOpenStarred={() => setShowStarredModal(true)}
            onMarkAllRead={handleMarkAllRead}
            isMobile={isMobile}
            isArchiveView={showArchivedChats}
            onArchive={handleArchiveConversation}
            onUnarchive={handleUnarchiveConversation}
          />
        )}
      </div>

      <main className={`flex-1 flex flex-col min-w-0 ${isMobile && !showMobileChat ? 'hidden' : ''}`}>
        {currentChat ? (
          <>
            <GlassChatHeader
              {...currentChat}
              onSearch={() => setShowSearchModal(true)}
              onBack={isMobile ? handleMobileBack : undefined}
              onMembersClick={() => setShowMembersPanel(true)}
              onVideoCall={handleStartVideoCall}
              onAudioCall={handleStartAudioCall}
              encryptionInfo={isEncryptedDM ? encryptionInfo : null}
              onEncryptionInfo={handleEncryptionInfo}
            />
            <GlassChatMessages
              messages={transformedMessages}
              onMessageDeleted={(message) => {
                if (currentConversation) {
                  setMessages((previous) => ({
                    ...previous,
                    [currentConversation.id]: (previous[currentConversation.id] || []).filter((item) => item.id !== message.id),
                  }));
                }
              }}
            />
            <GlassMessageInput
              conversationId={currentConversation.id}
              onSend={handleSendMessage}
              disabled={!isConnected || !encryptedComposerReady}
              prepareAttachment={isEncryptedDM ? prepareEncryptedAttachment : null}
              encrypted={isEncryptedDM && encryptedComposerReady}
              disabledReason={composerDisabledReason}
            />
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center bg-card">
            <div className="text-center">
              <div className="text-6xl mb-4">💬</div>
              <h2 className="text-2xl font-semibold text-foreground mb-2">Welcome to TeaTime</h2>
              <p className="text-muted-foreground">Select a conversation to start chatting</p>
            </div>
          </div>
        )}
      </main>

      <React.Suspense fallback={null}>
        {showNewGroupModal && (
          <NewGroupModal
            isOpen={showNewGroupModal}
            onClose={() => setShowNewGroupModal(false)}
            onGroupCreated={handleGroupCreated}
          />
        )}

        {showNewChatModal && (
          <NewChatModal
            isOpen={showNewChatModal}
            onClose={() => setShowNewChatModal(false)}
            onChatStarted={handleChatStarted}
            currentUserId={user.id}
          />
        )}

        {showStarredModal && (
          <StarredMessagesModal
            isOpen={showStarredModal}
            onClose={() => setShowStarredModal(false)}
            onMessageClick={handleStarredMessageClick}
          />
        )}

        {showSearchModal && (
          <SearchModal
            isOpen={showSearchModal}
            onClose={() => setShowSearchModal(false)}
            conversationId={currentConversation?.id}
            localMessages={currentConversation?.type === 'dm' ? currentMessages : null}
            onMessageClick={handleSearchMessageClick}
          />
        )}

        {showMembersPanel && (
          <MembersPanel
            isOpen={showMembersPanel}
            onClose={() => setShowMembersPanel(false)}
            conversation={currentConversation}
            currentUserId={user.id}
            onMemberAdded={() => {
              if (currentConversation) {
                setCurrentConversation((previous) => ({
                  ...previous,
                  member_count: (previous.member_count || 0) + 1,
                }));
              }
            }}
            onMemberRemoved={(member) => {
              if (member.left) {
                setCurrentConversation(null);
                setShowMobileChat(false);
                void loadConversations();
              } else if (currentConversation) {
                setCurrentConversation((previous) => ({
                  ...previous,
                  member_count: Math.max((previous.member_count || 1) - 1, 1),
                }));
              }
            }}
          />
        )}

        {(showVideoCall || isInCall) && (
          <VideoCallModal
            isOpen={showVideoCall || isInCall}
            onClose={handleEndVideoCall}
            conversationName={currentChat?.name || 'Video Call'}
            localStream={localStream}
            remoteStreams={remoteStreams}
            isMuted={isMuted}
            isVideoOff={isVideoOff}
            onToggleMute={toggleMute}
            onToggleVideo={toggleVideo}
            onEndCall={handleEndVideoCall}
            participants={participants}
            callState={callState}
            isScreenSharing={isScreenSharing}
            screenStream={screenStream}
            canScreenShare={canScreenShare}
            onToggleScreenShare={toggleScreenShare}
          />
        )}

        {!!incomingCall && (
          <IncomingCallModal
            isOpen={!!incomingCall}
            caller={incomingCall?.caller}
            callType={incomingCall?.callType}
            isGroup={incomingCall?.isGroup}
            conversationName={incomingCall?.conversationName}
            onAccept={async (withVideo) => {
              try {
                await acceptCall(withVideo);
                setShowVideoCall(true);
              } catch (error) {
                console.error('Failed to accept call:', error);
              }
            }}
            onDecline={declineCall}
          />
        )}

        {showProfileModal && (
          <ProfileModal
            isOpen={showProfileModal}
            onClose={() => setShowProfileModal(false)}
            user={currentUser}
            onLogout={onLogout}
            onProfileUpdated={async () => {
              try {
                setCurrentUser(await api.getMe());
              } catch (error) {
                console.error('Failed to refresh user:', error);
              }
            }}
          />
        )}
      </React.Suspense>
    </div>
  );
}
