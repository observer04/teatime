import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWebSocket } from '../useWebSocket';
import api from '../../services/api';
import wsService from '../../services/websocket';

vi.mock('../../services/api', () => ({
  default: {
    refreshSession: vi.fn(),
    clearSession: vi.fn(),
    getConversations: vi.fn().mockResolvedValue({ conversations: [] }),
  },
}));

vi.mock('../../services/websocket', () => ({
  default: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    send: vi.fn(() => true),
    joinRoom: vi.fn(() => true),
    leaveRoom: vi.fn(() => true),
    on: vi.fn(),
  },
}));

describe('useWebSocket', () => {
  let callbacks;
  let unsubscribers;

  beforeEach(() => {
    vi.clearAllMocks();
    callbacks = {};
    unsubscribers = [];

    wsService.on.mockImplementation((event, callback) => {
      callbacks[event] = callback;
      const unsubscribe = vi.fn();
      unsubscribers.push(unsubscribe);
      return unsubscribe;
    });
  });

  it('subscribes to realtime events and connects with the access token', () => {
    renderHook(() => useWebSocket('test-token', vi.fn()));

    expect(wsService.connect).toHaveBeenCalledWith('test-token');
    expect(wsService.on).toHaveBeenCalledWith('connection', expect.any(Function));
    expect(wsService.on).toHaveBeenCalledWith('message.new', expect.any(Function));
    expect(wsService.on).toHaveBeenCalledWith('message.deleted', expect.any(Function));
    expect(wsService.on).toHaveBeenCalledWith('receipt.updated', expect.any(Function));
    expect(wsService.on).toHaveBeenCalledWith('typing', expect.any(Function));
  });

  it('disconnects and clears room intent when the token is missing', () => {
    renderHook(() => useWebSocket(null, vi.fn()));

    expect(wsService.connect).not.toHaveBeenCalled();
    expect(wsService.disconnect).toHaveBeenCalledWith({ clearRooms: true });
  });

  it('rotates the WebSocket token without tearing down subscriptions', () => {
    const { rerender } = renderHook(
      ({ token }) => useWebSocket(token, vi.fn()),
      { initialProps: { token: 'old-token' } },
    );
    const subscriptionCount = wsService.on.mock.calls.length;

    rerender({ token: 'new-token' });

    expect(wsService.connect).toHaveBeenLastCalledWith('new-token');
    expect(wsService.on).toHaveBeenCalledTimes(subscriptionCount);
  });

  it('subscribes to every conversation after protocol authentication', async () => {
    api.getConversations.mockResolvedValueOnce({
      conversations: [{ id: 'conv-1' }, { id: 'conv-2' }],
    });
    renderHook(() => useWebSocket('token', vi.fn()));

    act(() => callbacks.connection({ status: 'connected' }));

    await waitFor(() => {
      expect(wsService.joinRoom).toHaveBeenCalledWith('conv-1');
      expect(wsService.joinRoom).toHaveBeenCalledWith('conv-2');
    });
  });

  it('updates connection state only for authenticated connection events', () => {
    const { result } = renderHook(() => useWebSocket('token', vi.fn()));

    act(() => callbacks.connection({ status: 'connected' }));
    expect(result.current.isConnected).toBe(true);

    act(() => callbacks.connection({ status: 'authenticating' }));
    expect(result.current.isConnected).toBe(false);
  });

  it('deduplicates repeated message events and notifies the parent once', () => {
    const onIncomingMessage = vi.fn();
    const { result } = renderHook(() => useWebSocket('token', onIncomingMessage));
    const payload = {
      id: 'msg-1',
      temp_id: 'temp-1',
      conversation_id: 'conv-1',
      sender_id: 'user-2',
      body_text: 'Hello',
      created_at: new Date().toISOString(),
      sender_username: 'bob',
    };

    act(() => {
      callbacks['message.new'](payload);
      callbacks['message.new'](payload);
    });

    expect(result.current.messages['conv-1']).toHaveLength(1);
    expect(onIncomingMessage).toHaveBeenCalledTimes(1);
  });

  it('removes messages after a deletion event', () => {
    const { result } = renderHook(() => useWebSocket('token', vi.fn()));

    act(() => callbacks['message.new']({
      id: 'msg-1',
      conversation_id: 'conv-1',
      sender_id: 'user-2',
      body_text: 'Hello',
      created_at: new Date().toISOString(),
    }));
    act(() => callbacks['message.deleted']({
      message_id: 'msg-1',
      conversation_id: 'conv-1',
    }));

    expect(result.current.messages['conv-1']).toEqual([]);
  });

  it('only upgrades receipt state', () => {
    const { result } = renderHook(() => useWebSocket('token', vi.fn()));

    act(() => callbacks['message.new']({
      id: 'msg-1',
      conversation_id: 'conv-1',
      sender_id: 'me',
      body_text: 'My message',
      created_at: new Date().toISOString(),
    }));
    act(() => callbacks['receipt.updated']({
      conversation_id: 'conv-1',
      message_id: 'msg-1',
      status: 'read',
    }));
    act(() => callbacks['receipt.updated']({
      conversation_id: 'conv-1',
      message_id: 'msg-1',
      status: 'delivered',
    }));

    expect(result.current.messages['conv-1'][0].receipt_status).toBe('read');
  });

  it('adds a temporary id and rejects sends while offline', () => {
    const { result } = renderHook(() => useWebSocket('token', vi.fn()));

    const tempId = result.current.sendMessage('conv-1', 'hello', 'att-1');
    expect(tempId).toEqual(expect.any(String));
    expect(wsService.send).toHaveBeenCalledWith('message.send', expect.objectContaining({
      conversation_id: 'conv-1',
      body_text: 'hello',
      attachment_id: 'att-1',
      temp_id: tempId,
    }));

    wsService.send.mockReturnValueOnce(false);
    expect(() => result.current.sendMessage('conv-1', 'offline')).toThrow(/offline/i);
  });

  it('delegates room membership to the reconnect-aware service', () => {
    const { result } = renderHook(() => useWebSocket('token', vi.fn()));

    result.current.joinRoom('conv-1');
    result.current.leaveRoom('conv-1');

    expect(wsService.joinRoom).toHaveBeenCalledWith('conv-1');
    expect(wsService.leaveRoom).toHaveBeenCalledWith('conv-1');
  });

  it('tracks typing users by conversation', () => {
    const { result } = renderHook(() => useWebSocket('token', vi.fn()));

    act(() => callbacks.typing({
      conversation_id: 'conv-1',
      user_id: 'user-2',
      username: 'bob',
      is_typing: true,
    }));
    expect(result.current.typingUsers['conv-1']).toEqual({ 'user-2': 'bob' });

    act(() => callbacks.typing({
      conversation_id: 'conv-1',
      user_id: 'user-2',
      username: 'bob',
      is_typing: false,
    }));
    expect(result.current.typingUsers['conv-1']).toEqual({});
  });

  it('refreshes the access token after WebSocket authentication failure', async () => {
    api.refreshSession.mockResolvedValue({ access_token: 'fresh-token' });
    renderHook(() => useWebSocket('expired-token', vi.fn()));

    await act(async () => callbacks['auth.failed']({ code: 'auth_failed' }));

    await waitFor(() => expect(wsService.connect).toHaveBeenCalledWith('fresh-token'));
    expect(api.clearSession).not.toHaveBeenCalled();
  });

  it('unsubscribes and disconnects on unmount', () => {
    const { unmount } = renderHook(() => useWebSocket('token', vi.fn()));
    unmount();

    for (const unsubscribe of unsubscribers) {
      expect(unsubscribe).toHaveBeenCalled();
    }
    expect(wsService.disconnect).toHaveBeenCalledWith({ clearRooms: true });
  });
});
