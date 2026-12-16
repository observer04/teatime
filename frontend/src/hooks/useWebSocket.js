import React from 'react';
import api from '../services/api';
import e2ee from '../services/e2ee';
import wsService from '../services/websocket';

function sortMessages(messages) {
  return [...messages].sort((left, right) => {
    const timeDifference = new Date(left.created_at || 0).getTime() - new Date(right.created_at || 0).getTime();
    if (timeDifference !== 0) return timeDifference;
    return String(left.id || left.temp_id || '').localeCompare(String(right.id || right.temp_id || ''));
  });
}

function mergeMessage(list, incoming) {
  const existingIndex = list.findIndex((message) => {
    if (incoming.id && message.id === incoming.id) return true;
    if (incoming.client_message_id && message.client_message_id === incoming.client_message_id) return true;
    return incoming.temp_id && message.temp_id === incoming.temp_id;
  });

  if (existingIndex === -1) return sortMessages([...list, incoming]);

  const next = [...list];
  next[existingIndex] = { ...next[existingIndex], ...incoming };
  return sortMessages(next);
}

function messageIdentity(message) {
  if (message?.client_message_id) return `client:${message.client_message_id}`;
  if (message?.id) return `server:${message.id}`;
  if (message?.temp_id) return `temp:${message.temp_id}`;
  return null;
}

function createTempId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `temp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeRealtimeMessage(payload) {
  return {
    id: payload.id,
    temp_id: payload.temp_id,
    conversation_id: payload.conversation_id,
    sender_id: payload.sender_id,
    body_text: payload.body_text,
    created_at: payload.created_at,
    attachment_id: payload.attachment_id,
    attachment: payload.attachment,
    receipt_status: 'sent',
    sender: {
      id: payload.sender_id,
      username: payload.sender_username,
    },
  };
}

export function useWebSocket(token, onIncomingMessage, user) {
  const [isConnected, setIsConnected] = React.useState(false);
  const [messages, setMessagesState] = React.useState({});
  const [typingUsers, setTypingUsers] = React.useState({});
  const [encryptionReady, setEncryptionReady] = React.useState(false);
  const [encryptionError, setEncryptionError] = React.useState(null);
  const messagesRef = React.useRef({});
  const onMessageRef = React.useRef(onIncomingMessage);
  const userRef = React.useRef(user);
  const conversationCacheRef = React.useRef(new Map());
  const seenMessageKeysRef = React.useRef(new Set());

  React.useEffect(() => {
    onMessageRef.current = onIncomingMessage;
  }, [onIncomingMessage]);

  React.useEffect(() => {
    userRef.current = user;
  }, [user]);

  const setMessages = React.useCallback((updater) => {
    setMessagesState((previous) => {
      const next = typeof updater === 'function' ? updater(previous) : updater;
      messagesRef.current = next;
      for (const conversationMessages of Object.values(next || {})) {
        for (const message of conversationMessages || []) {
          const key = messageIdentity(message);
          if (key) seenMessageKeysRef.current.add(key);
        }
      }
      return next;
    });
  }, []);

  const cacheConversations = React.useCallback((conversations) => {
    for (const conversation of conversations || []) {
      conversationCacheRef.current.set(conversation.id, conversation);
    }
  }, []);

  React.useEffect(() => {
    const unsubConnection = wsService.on('connection', ({ status }) => {
      const connected = status === 'connected';
      setIsConnected(connected);

      if (connected) {
        void api.getConversations()
          .then((data) => {
            cacheConversations(data.conversations || []);
            for (const conversation of data.conversations || []) {
              wsService.joinRoom(conversation.id);
            }
          })
          .catch(() => {});
      }
    });

    const unsubAuthFailed = wsService.on('auth.failed', async () => {
      try {
        const session = await api.refreshSession();
        if (session?.access_token) {
          wsService.connect(session.access_token);
        } else {
          api.clearSession();
        }
      } catch {
        setIsConnected(false);
      }
    });

    const unsubMessage = wsService.on('message.new', (payload) => {
      void (async () => {
        const rawMessage = normalizeRealtimeMessage(payload);
        const normalizedMessage = await e2ee.decryptMessage(rawMessage);
        const conversationId = payload.conversation_id;
        const key = messageIdentity(normalizedMessage);
        const wasAlreadyPresent = Boolean(key && seenMessageKeysRef.current.has(key));
        if (key) seenMessageKeysRef.current.add(key);

        setMessages((previous) => ({
          ...previous,
          [conversationId]: mergeMessage(previous[conversationId] || [], normalizedMessage),
        }));

        if (!wasAlreadyPresent) onMessageRef.current?.(normalizedMessage);
      })().catch((error) => {
        console.error('Failed to process encrypted realtime message:', error);
      });
    });

    const unsubDeleted = wsService.on('message.deleted', (payload) => {
      const conversationId = payload.conversation_id;
      setMessages((previous) => {
        const conversationMessages = previous[conversationId];
        if (!conversationMessages) return previous;

        return {
          ...previous,
          [conversationId]: conversationMessages.filter((message) => message.id !== payload.message_id),
        };
      });
    });

    const unsubReceipt = wsService.on('receipt.updated', (payload) => {
      const messageIds = (payload.message_ids || [payload.message_id]).filter(Boolean);
      const conversationId = payload.conversation_id;
      const nextStatus = payload.status;

      setMessages((previous) => {
        const conversationMessages = previous[conversationId];
        if (!conversationMessages) return previous;

        return {
          ...previous,
          [conversationId]: conversationMessages.map((message) => {
            if (!messageIds.includes(message.id)) return message;

            const currentStatus = message.receipt_status || 'sent';
            const shouldUpgrade =
              (currentStatus === 'sent' && (nextStatus === 'delivered' || nextStatus === 'read')) ||
              (currentStatus === 'delivered' && nextStatus === 'read');

            return shouldUpgrade ? { ...message, receipt_status: nextStatus } : message;
          }),
        };
      });
    });

    const unsubTyping = wsService.on('typing', (payload) => {
      const conversationId = payload.conversation_id;
      const userId = payload.user_id;
      if (!conversationId || !userId) return;

      setTypingUsers((previous) => {
        const current = { ...(previous[conversationId] || {}) };
        if (payload.is_typing) current[userId] = payload.username;
        else delete current[userId];
        return { ...previous, [conversationId]: current };
      });
    });

    return () => {
      unsubConnection();
      unsubAuthFailed();
      unsubMessage();
      unsubDeleted();
      unsubReceipt();
      unsubTyping();
      wsService.disconnect({ clearRooms: true });
    };
  }, [cacheConversations, setMessages]);

  React.useEffect(() => {
    let cancelled = false;

    const initialize = async () => {
      if (!token || !user) {
        wsService.disconnect({ clearRooms: true });
        setIsConnected(false);
        setEncryptionReady(false);
        return;
      }

      try {
        await e2ee.initialize(user);
        if (!cancelled) {
          setEncryptionReady(true);
          setEncryptionError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setEncryptionReady(false);
          setEncryptionError(error);
        }
      } finally {
        if (!cancelled) wsService.connect(token);
      }
    };

    void initialize();
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  const getConversation = React.useCallback(async (conversationId) => {
    const cached = conversationCacheRef.current.get(conversationId);
    if (cached?.members?.length || cached?.other_user) return cached;

    const conversation = await api.getConversation(conversationId);
    conversationCacheRef.current.set(conversationId, conversation);
    return conversation;
  }, []);

  const sendMessage = React.useCallback(async (
    conversationId,
    bodyText,
    attachmentId = null,
    encryptedAttachment = null,
  ) => {
    const currentUser = userRef.current;
    if (!currentUser?.id) throw new Error('You must be signed in to send a message.');

    const conversation = await getConversation(conversationId);
    let outboundBody = bodyText || '';

    if (conversation.type === 'dm') {
      const recipient = conversation.other_user
        || (conversation.members || []).find((member) => member.user_id !== currentUser.id)?.user;
      if (!recipient?.id) {
        throw new Error('TeaTime could not identify the encrypted message recipient.');
      }
      outboundBody = await e2ee.encryptDMMessage({
        conversationId,
        senderUserId: currentUser.id,
        recipientUserId: recipient.id,
        bodyText: bodyText || '',
        attachment: encryptedAttachment,
      });
    } else if (encryptedAttachment) {
      throw new Error('Encrypted group media is not available until group sender keys are implemented.');
    }

    const tempId = createTempId();
    const payload = {
      conversation_id: conversationId,
      body_text: outboundBody,
      temp_id: tempId,
    };
    if (attachmentId) payload.attachment_id = attachmentId;

    if (!wsService.send('message.send', payload)) {
      throw new Error('You are offline. The message was not sent.');
    }

    return tempId;
  }, [getConversation]);

  const decryptMessages = React.useCallback((messageList) => e2ee.decryptMessages(messageList), []);
  const prepareEncryptedAttachment = React.useCallback((file) => e2ee.prepareAttachment(file), []);
  const getSecurityInfo = React.useCallback((peerUserId) => e2ee.getSecurityInfo(peerUserId), []);

  const joinRoom = React.useCallback((conversationId) => wsService.joinRoom(conversationId), []);
  const leaveRoom = React.useCallback((conversationId) => wsService.leaveRoom(conversationId), []);

  const startTyping = React.useCallback((conversationId) => {
    wsService.send('typing.start', { conversation_id: conversationId });
  }, []);

  const stopTyping = React.useCallback((conversationId) => {
    wsService.send('typing.stop', { conversation_id: conversationId });
  }, []);

  const markAsRead = React.useCallback((messageId) => {
    wsService.send('receipt.read', { message_id: messageId });
  }, []);

  return {
    isConnected,
    messages,
    setMessages,
    typingUsers,
    encryptionReady,
    encryptionError,
    sendMessage,
    decryptMessages,
    prepareEncryptedAttachment,
    getSecurityInfo,
    joinRoom,
    leaveRoom,
    startTyping,
    stopTyping,
    markAsRead,
  };
}
