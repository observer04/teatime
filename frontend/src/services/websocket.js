const RAW_WS_BASE = import.meta.env.VITE_WS_BASE?.trim();

function resolveWebSocketBase() {
  if (typeof window === 'undefined') {
    return RAW_WS_BASE || 'ws://localhost:8080/ws';
  }

  const browserProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';

  if (!RAW_WS_BASE) {
    if (window.location.port === '5173') {
      return `${browserProtocol}//${window.location.hostname}:8080/ws`;
    }
    return `${browserProtocol}//${window.location.host}/ws`;
  }

  try {
    const resolved = new URL(RAW_WS_BASE, window.location.origin);
    if (resolved.protocol === 'http:') resolved.protocol = 'ws:';
    if (resolved.protocol === 'https:') resolved.protocol = 'wss:';

    const configuredForLocalhost = ['localhost', '127.0.0.1', '0.0.0.0'].includes(resolved.hostname);
    const browserIsRemote = !['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (configuredForLocalhost && browserIsRemote) {
      resolved.hostname = window.location.hostname;
    }

    if (!resolved.pathname || resolved.pathname === '/') {
      resolved.pathname = '/ws';
    }

    return resolved.toString();
  } catch {
    return RAW_WS_BASE;
  }
}

const WS_BASE = resolveWebSocketBase();

class WebSocketService {
  constructor() {
    this.ws = null;
    this.token = null;
    this.authenticated = false;
    this.listeners = new Map();
    this.desiredRooms = new Set();
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 8;
    this.reconnectDelay = 1000;
    this.reconnectTimer = null;
    this.manuallyClosed = false;
    this.suppressReconnect = false;

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (this.token && !this.ws && !this.manuallyClosed) {
          this.reconnectAttempts = 0;
          this.connect(this.token);
        }
      });
    }
  }

  connect(token) {
    if (!token) return false;

    const tokenChanged = Boolean(this.token && this.token !== token);
    this.token = token;
    this.manuallyClosed = false;
    this.suppressReconnect = false;
    this.clearReconnectTimer();

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (!tokenChanged) return true;

      const staleSocket = this.ws;
      this.ws = null;
      staleSocket.close(4000, 'access token refreshed');
    }

    this.emit('connection', { status: 'connecting' });

    const socket = new WebSocket(WS_BASE);
    this.ws = socket;
    this.authenticated = false;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.emit('connection', { status: 'authenticating' });
      this.rawSend('auth', { token: this.token });
    };

    socket.onmessage = (event) => {
      // A frame normally holds one JSON message, but tolerate newline-delimited
      // batches so a multi-message frame never drops signaling such as an offer.
      const frame = typeof event.data === 'string' ? event.data : String(event.data);
      for (const line of frame.split('\n')) {
        if (this.ws !== socket) return;
        if (!line.trim()) continue;
        this.handleFrameLine(socket, line);
      }
    };

    socket.onclose = (event) => {
      if (this.ws !== socket) return;

      this.ws = null;
      this.authenticated = false;
      this.emit('connection', {
        status: 'disconnected',
        code: event.code,
        reason: event.reason,
      });

      const shouldReconnect = !this.manuallyClosed && !this.suppressReconnect && Boolean(this.token);
      this.suppressReconnect = false;
      if (shouldReconnect) this.scheduleReconnect();
    };

    socket.onerror = (error) => {
      if (this.ws !== socket) return;
      this.emit('error', { code: 'socket_error', message: 'WebSocket connection error', cause: error });
    };

    return true;
  }

  handleFrameLine(socket, line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      this.emit('error', { code: 'invalid_message', message: 'Received malformed WebSocket data', cause: error });
      return;
    }

    if (message.type === 'auth.success') {
      this.authenticated = true;
      this.reconnectAttempts = 0;
      this.emit('auth.success', message.payload);
      this.emit('connection', { status: 'connected' });

      for (const conversationId of this.desiredRooms) {
        this.rawSend('room.join', { conversation_id: conversationId });
      }
      return;
    }

    if (message.type === 'error' && message.payload?.code === 'auth_failed') {
      this.authenticated = false;
      this.suppressReconnect = true;
      this.emit('auth.failed', message.payload);
      socket.close(4001, 'authentication failed');
      return;
    }

    this.emit(message.type, message.payload);
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.manuallyClosed || !this.token) return;

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.emit('connection', { status: 'failed' });
      return;
    }

    const attempt = this.reconnectAttempts;
    const baseDelay = this.reconnectDelay * (2 ** attempt);
    const jitter = Math.random() * 500;
    const delay = Math.min(baseDelay + jitter, 30000);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAttempts += 1;
      this.connect(this.token);
    }, delay);
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnect({ clearRooms = true } = {}) {
    this.manuallyClosed = true;
    this.suppressReconnect = true;
    this.token = null;
    this.authenticated = false;
    this.clearReconnectTimer();

    const socket = this.ws;
    this.ws = null;
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      socket.close(1000, 'client disconnected');
    }

    if (clearRooms) this.desiredRooms.clear();
    this.emit('connection', { status: 'disconnected' });
  }

  rawSend(type, payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type, payload }));
    return true;
  }

  send(type, payload) {
    if (type === 'room.join') {
      this.desiredRooms.add(payload.conversation_id);
      return this.authenticated ? this.rawSend(type, payload) : true;
    }

    if (type === 'room.leave') {
      this.desiredRooms.delete(payload.conversation_id);
      return this.authenticated ? this.rawSend(type, payload) : true;
    }

    if (!this.authenticated) return false;
    return this.rawSend(type, payload);
  }

  joinRoom(conversationId) {
    if (!conversationId) return false;
    return this.send('room.join', { conversation_id: conversationId });
  }

  leaveRoom(conversationId) {
    if (!conversationId) return false;
    return this.send('room.leave', { conversation_id: conversationId });
  }

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);

    return () => {
      const callbacks = this.listeners.get(event);
      callbacks?.delete(callback);
      if (callbacks?.size === 0) this.listeners.delete(event);
    };
  }

  emit(event, data) {
    const callbacks = this.listeners.get(event);
    if (!callbacks) return;

    for (const callback of [...callbacks]) {
      try {
        callback(data);
      } catch (error) {
        console.error(`WebSocket listener failed for ${event}:`, error);
      }
    }
  }
}

export { WS_BASE };
export default new WebSocketService();
