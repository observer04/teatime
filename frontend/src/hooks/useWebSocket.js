import React from 'react';
import api from '../services/api';
import wsService from '../services/websocket';

function mergeMessage(list, incoming) {
  const existingIndex = list.findIndex((message) => {
    if (incoming.id && message.id === incoming.id) return true;
    return incoming.temp_id && message.temp_id === incoming.temp_id;
  });

  if (existingIndex === -1) return [...list, incoming];

  const next = [...list];
  next[existingIndex] = { ...next[existingIndex], ...incoming };
  return next;
}

function createTempId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `temp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function useWebSocket(token, onIncomingMessage) {
  const [isConnected, setIsConnected] = React.useState(false);
  const [messages, setMessagesState] = React.useState({});
  const [typingUsers, setTypingUsers] = React.useState({});
  const messagesRef = React.useRef({});
  const onMessageRef = React.useRef(onIncomingMessage);

  React.useEffect(() => {
    onMessageRef.current = onIncomingMessage;
  }, [onIncomingMessage]);

  const setMessages = React.useCallback((updater) => {
    setMessagesState((previous) => {
      const next = typeof updater === 'function' ? updater(previous) : updater;
      messagesRef.current = next;
      return next;
    });
  }, []);

  // Event subscriptions live for the hook's lifetime. Keeping them separate
  // from the token effect avoids tearing down room intent whenever a rotated
  // access token arrives.
  React.useEffect(() => {
    const unsubConnection = wsService.on('connection', ({ status }) => {
      const connected = status === 'connected';
      setIsConnected(connected);

      if (connected) {
        // A user must be subscribed to every conversation to receive messages
        // while another chat is open. Rebuild those subscriptions after every
        // reconnect, not only when a conversation is clicked.
        void api.getConversations()
          .then((data) => {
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
        // Stay signed in while offline. The service reconnects on the browser's
        // next online event and retries authentication then.
        setIsConnected(false);
      }
    });

    const unsubMessage = wsService.on('message.new', (payload) => {
      const normalizedMessage = {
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

      const conversationId = payload.conversation_id;
      const current = messagesRef.current[conversationId] || [];
      const wasAlreadyPresent = current.some((message) => {
        if (payload.id && message.id === payload.id) return true;
        return payload.temp_id && message.temp_id === payload.temp_id;
      });

      setMessages((previous) => ({
        ...previous,
        [conversationId]: mergeMessage(previous[conversationId] || [], normalizedMessage),
      }));

      if (!wasAlreadyPresent) onMessageRef.current?.(normalizedMessage);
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
  }, [setMessages]);

  React.useEffect(() => {
    if (token) {
      wsService.connect(token);
    } else {
      wsService.disconnect({ clearRooms: true });
      setIsConnected(false);
    }
  }, [token]);

  const sendMessage = React.useCallback((conversationId, bodyText, attachmentId = null) => {
    const tempId = createTempId();
    const payload = {
      conversation_id: conversationId,
      body_text: bodyText || '',
      temp_id: tempId,
    };

    if (attachmentId) payload.attachment_id = attachmentId;

    if (!wsService.send('message.send', payload)) {
      throw new Error('You are offline. The message was not sent.');
    }

    return tempId;
  }, []);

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
    sendMessage,
    joinRoom,
    leaveRoom,
    startTyping,
    stopTyping,
    markAsRead,
  };
}
