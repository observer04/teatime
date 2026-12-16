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
const ConversationInfoPanel = React.lazy(() => import('./ConversationInfoPanel'));
const VideoCallModal = React.lazy(() => import('./VideoCallModal'));
const IncomingCallModal = React.lazy(() => import('./IncomingCallModal'));
const ProfileModal = React.lazy(() => import('./ProfileModal'));

import { CallsTab } from './CallsTab';
import api from '../services/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useWebRTC } from '../hooks/useWebRTC';
import { useConversationDetails, useConversationEvents } from '../hooks/useConversationDetails';
import { useMutedConversations } from '../lib/mutedChats';
import { buildChatMenuItems, userDisplayName } from '../lib/conversationInfo';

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
  const [infoPanelView, setInfoPanelView] = React.useState(null); // null = closed, else the view to open
  const [showMobileChat, setShowMobileChat] = React.useState(false);
  const [showProfileModal, setShowProfileModal] = React.useState(false);
  const [currentUser, setCurrentUser] = React.useState(user);
  const [encryptionInfo, setEncryptionInfo] = React.useState(null);

  const isMobile = useIsMobile();
  const { mutedIds, toggleMuted } = useMutedConversations();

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
    screenSharingSince,
    canScreenShare,
    toggleScreenShare,
    localUserId,
    lastLeft,
    getAudioLevels,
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

  const handleChatSelect = async (chatId, knownConversation = null) => {
    const conversation = knownConversation
      || conversations.find((item) => item.id === chatId)
      || archivedConversations.find((item) => item.id === chatId);
    if (!conversation) return;

    setInfoPanelView(null);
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

  const { details: conversationDetails, loading: detailsLoading, refresh: refreshDetails, patchDetails } = useConversationDetails(currentConversation?.id);

  const leaveCurrentConversation = React.useCallback((conversationId) => {
    setInfoPanelView(null);
    setConversations((previous) => previous.filter((item) => item.id !== conversationId));
    setCurrentConversation((previous) => (previous?.id === conversationId ? null : previous));
    setShowMobileChat(false);
  }, []);

  useConversationEvents({
    userId: user.id,
    conversations,
    setConversations,
    onRemovedSelf: leaveCurrentConversation,
    onNeedsReload: () => void loadConversations(),
  });

  // Keep the open chat's title/description/member count in step with the list (renames, joins, leaves).
  React.useEffect(() => {
    setCurrentConversation((previous) => {
      const fresh = previous && conversations.find((item) => item.id === previous.id);
      if (!fresh) return previous;
      const changed = ['title', 'description', 'member_count'].some((key) => fresh[key] !== previous[key]);
      return changed ? { ...previous, title: fresh.title, description: fresh.description, member_count: fresh.member_count } : previous;
    });
  }, [conversations]);

  const handlePatchConversation = (patch) => {
    patchDetails(patch);
    setConversations((previous) => previous.map((item) => (
      item.id === currentConversation?.id ? { ...item, ...patch } : item
    )));
  };

  const handleOpenDirectMessage = async (userId) => {
    try {
      const dm = await api.createConversation('dm', [userId]);
      const full = await api.getConversation(dm.id);
      const conversation = { ...dm, ...full };
      setConversations((previous) => (
        previous.some((item) => item.id === conversation.id) ? previous : [conversation, ...previous]
      ));
      await handleChatSelect(conversation.id, conversation);
    } catch (error) {
      alert(error.message || 'Could not open this chat.');
    }
  };

  const isArchivedChat = archivedConversations.some((item) => item.id === currentConversation?.id);

  const handleChatMenuSelect = (action) => {
    if (!currentConversation) return;
    const id = currentConversation.id;
    switch (action) {
      case 'info': setInfoPanelView('main'); break;
      case 'search': setShowSearchModal(true); break;
      case 'mute': toggleMuted(id); break;
      case 'starred': setInfoPanelView('starred'); break;
      case 'exit': setInfoPanelView('exit'); break;
      case 'block': setInfoPanelView('block'); break;
      case 'archive':
        void (isArchivedChat ? handleUnarchiveConversation(id) : handleArchiveConversation(id));
        setShowMobileChat(false);
        break;
      default:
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
    setShowNewChatModal(false);
    void handleChatSelect(conversation.id, conversation);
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

  // Realtime messages only carry a username; resolve display names/avatars from the member list.
  const memberLookup = new Map((conversationDetails?.members || []).map((member) => [member.id, member]));

  const transformedMessages = currentMessages.map((message) => {
    const encryptedAttachment = message.e2ee_attachment;
    const senderId = message.user_id || message.sender_id;
    const knownMember = memberLookup.get(senderId);
    return {
      id: message.id,
      clientMessageId: message.client_message_id,
      sender: {
        id: senderId,
        name: knownMember?.name
          || (message.sender?.display_name || message.sender?.username || message.username || 'Unknown'),
        avatar: knownMember?.avatarUrl || message.sender?.avatar_url || message.avatar_url,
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
          ? (currentConversation.title || 'Group')
          : userDisplayName(currentConversation.other_user),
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
            mutedIds={mutedIds}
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
              onInfoClick={() => setInfoPanelView('main')}
              menuItems={buildChatMenuItems({
                isGroup: currentChat.isChannel,
                isMuted: mutedIds.has(currentConversation.id),
                isArchived: isArchivedChat,
                isBlocked: Boolean(conversationDetails?.blocked_by_me),
              })}
              onMenuSelect={handleChatMenuSelect}
              onVideoCall={handleStartVideoCall}
              onAudioCall={handleStartAudioCall}
              encryptionInfo={isEncryptedDM ? encryptionInfo : null}
            />
            <GlassChatMessages
              messages={transformedMessages}
              showSenderNames={currentChat.isChannel}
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

      {infoPanelView && currentConversation && (
        <React.Suspense fallback={null}>
          <ConversationInfoPanel
            key={`${currentConversation.id}:${infoPanelView}`}
            initialView={infoPanelView}
            conversation={currentConversation}
            details={conversationDetails}
            detailsLoading={detailsLoading}
            user={user}
            messages={currentMessages}
            decryptMessages={decryptMessages}
            isMuted={mutedIds.has(currentConversation.id)}
            onToggleMute={() => toggleMuted(currentConversation.id)}
            onClose={() => setInfoPanelView(null)}
            onAudioCall={handleStartAudioCall}
            onVideoCall={handleStartVideoCall}
            onSearch={() => setShowSearchModal(true)}
            onEncryptionInfo={handleEncryptionInfo}
            onRefresh={refreshDetails}
            onPatched={handlePatchConversation}
            onExitGroup={leaveCurrentConversation}
            onOpenDirectMessage={handleOpenDirectMessage}
          />
        </React.Suspense>
      )}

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
            screenSharingSince={screenSharingSince}
            canScreenShare={canScreenShare}
            onToggleScreenShare={toggleScreenShare}
            localUserId={localUserId}
            lastLeft={lastLeft}
            getAudioLevels={getAudioLevels}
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
