import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.sentMessages = [];
    this.closeCalled = false;
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  message(type, payload) {
    this.onmessage?.({ data: JSON.stringify({ type, payload }) });
  }

  rawFrame(data) {
    this.onmessage?.({ data });
  }

  send(data) {
    this.sentMessages.push(JSON.parse(data));
  }

  close(code = 1000, reason = '') {
    this.closeCalled = true;
    this.readyState = MockWebSocket.CLOSED;
    this.closeCode = code;
    this.closeReason = reason;
    this.onclose?.({ code, reason });
  }

  closeFromServer(code = 1006, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

describe('WebSocketService', () => {
  let wsService;

  beforeEach(async () => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.resetModules();

    const mod = await import('../../services/websocket.js');
    wsService = mod.default;
    wsService.listeners = new Map();
  });

  afterEach(() => {
    wsService.disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts without a socket', () => {
    expect(wsService.ws).toBeNull();
  });

  it('registers listeners and supports unsubscribe', () => {
    const callback = vi.fn();
    const unsubscribe = wsService.on('test.event', callback);

    wsService.emit('test.event', { data: 'hello' });
    expect(callback).toHaveBeenCalledWith({ data: 'hello' });

    unsubscribe();
    wsService.emit('test.event', { data: 'after unsubscribe' });
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('does not report connected until protocol authentication succeeds', () => {
    const connection = vi.fn();
    wsService.on('connection', connection);

    wsService.connect('jwt');
    const socket = MockWebSocket.instances[0];
    socket.open();

    expect(socket.sentMessages[0]).toEqual({
      type: 'auth',
      payload: { token: 'jwt' },
    });
    expect(connection).not.toHaveBeenCalledWith({ status: 'connected' });
    expect(wsService.send('message.send', { body_text: 'too early' })).toBe(false);

    socket.message('auth.success', { user_id: 'user-1' });
    expect(connection).toHaveBeenCalledWith({ status: 'connected' });
    expect(wsService.send('message.send', { body_text: 'hello' })).toBe(true);
  });

  it('queues room intent and restores it after authentication', () => {
    wsService.connect('jwt');
    const socket = MockWebSocket.instances[0];

    expect(wsService.joinRoom('conv-1')).toBe(true);
    expect(socket.sentMessages).toHaveLength(0);

    socket.open();
    socket.message('auth.success', { user_id: 'user-1' });

    expect(socket.sentMessages).toContainEqual({
      type: 'room.join',
      payload: { conversation_id: 'conv-1' },
    });
  });

  it('preserves room intent across access-token rotation', () => {
    wsService.connect('old-token');
    const first = MockWebSocket.instances[0];
    first.open();
    first.message('auth.success', {});
    wsService.joinRoom('conv-1');

    wsService.connect('new-token');
    const second = MockWebSocket.instances[1];
    second.open();
    second.message('auth.success', {});

    expect(second.sentMessages).toContainEqual({
      type: 'room.join',
      payload: { conversation_id: 'conv-1' },
    });
  });

  it('schedules a bounded reconnect after an unexpected close', () => {
    wsService.connect('jwt');
    const socket = MockWebSocket.instances[0];
    socket.open();
    socket.message('auth.success', {});
    socket.closeFromServer();

    expect(wsService.reconnectTimer).not.toBeNull();
    vi.runOnlyPendingTimers();
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it('does not reconnect after an intentional disconnect', () => {
    wsService.connect('jwt');
    const socket = MockWebSocket.instances[0];
    socket.open();
    socket.message('auth.success', {});

    wsService.disconnect();

    expect(socket.closeCalled).toBe(true);
    expect(wsService.ws).toBeNull();
    expect(wsService.reconnectTimer).toBeNull();
  });

  it('emits a structured error for malformed server data', () => {
    const errorCallback = vi.fn();
    wsService.on('error', errorCallback);
    wsService.connect('jwt');
    const socket = MockWebSocket.instances[0];
    socket.open();

    socket.onmessage({ data: '{not-json' });

    expect(errorCallback).toHaveBeenCalledWith(expect.objectContaining({
      code: 'invalid_message',
    }));
  });

  describe('multi-message frames', () => {
    function openSocket() {
      wsService.connect('token');
      const socket = MockWebSocket.instances.at(-1);
      socket.open();
      return socket;
    }

    it('dispatches every newline-delimited message in a frame, in order', () => {
      const socket = openSocket();
      const seen = [];
      wsService.on('call.offer', (p) => seen.push(['offer', p.n]));
      wsService.on('call.ice_candidate', (p) => seen.push(['ice', p.n]));

      socket.rawFrame([
        JSON.stringify({ type: 'call.offer', payload: { n: 1 } }),
        JSON.stringify({ type: 'call.ice_candidate', payload: { n: 2 } }),
        JSON.stringify({ type: 'call.ice_candidate', payload: { n: 3 } }),
      ].join('\n'));

      expect(seen).toEqual([['offer', 1], ['ice', 2], ['ice', 3]]);
    });

    it('ignores blank lines and tolerates a trailing newline', () => {
      const socket = openSocket();
      const callback = vi.fn();
      wsService.on('call.answer', callback);

      socket.rawFrame(`\n${JSON.stringify({ type: 'call.answer', payload: { n: 1 } })}\n\n`);

      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('reports a malformed line but still delivers the others', () => {
      const socket = openSocket();
      const callback = vi.fn();
      const onError = vi.fn();
      wsService.on('call.offer', callback);
      wsService.on('error', onError);

      socket.rawFrame(`not json\n${JSON.stringify({ type: 'call.offer', payload: { n: 1 } })}`);

      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_message' }));
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('still handles a single-message frame', () => {
      const socket = openSocket();
      const callback = vi.fn();
      wsService.on('call.offer', callback);

      socket.message('call.offer', { n: 1 });

      expect(callback).toHaveBeenCalledWith({ n: 1 });
    });
  });
});
