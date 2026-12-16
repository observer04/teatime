const RAW_API_BASE = import.meta.env.VITE_API_BASE?.trim();

function resolveApiBase() {
  if (typeof window === 'undefined') {
    return (RAW_API_BASE || 'http://localhost:8080').replace(/\/$/, '');
  }

  if (!RAW_API_BASE) {
    if (window.location.port === '5173') {
      return `${window.location.protocol}//${window.location.hostname}:8080`;
    }
    return `${window.location.origin}/api`;
  }

  try {
    const resolved = new URL(RAW_API_BASE, window.location.origin);
    const configuredForLocalhost = ['localhost', '127.0.0.1', '0.0.0.0'].includes(resolved.hostname);
    const browserIsRemote = !['localhost', '127.0.0.1'].includes(window.location.hostname);

    if (configuredForLocalhost && browserIsRemote) {
      resolved.hostname = window.location.hostname;
    }

    return resolved.toString().replace(/\/$/, '');
  } catch {
    return RAW_API_BASE.replace(/\/$/, '');
  }
}

const API_BASE = resolveApiBase();

class ApiService {
  constructor() {
    this.baseURL = API_BASE;
    this.refreshPromise = null;
  }

  getToken() {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem('token');
  }

  setSession(accessToken, user) {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('token', accessToken);
      if (user) {
        localStorage.setItem('user', JSON.stringify(user));
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('auth:refreshed', {
        detail: { access_token: accessToken, user },
      }));
    }
  }

  clearSession({ notify = true } = {}) {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
    }

    if (notify && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('auth:expired'));
    }
  }

  async parseResponse(response) {
    if (response.status === 204) return {};

    try {
      return await response.json();
    } catch {
      return {};
    }
  }

  buildHeaders(options) {
    const headers = { ...(options.headers || {}) };
    const bodyIsFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

    if (options.body !== undefined && !bodyIsFormData && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const token = this.getToken();
    if (token && !options.skipAuthorization) {
      headers.Authorization = `Bearer ${token}`;
    }

    return headers;
  }

  async refreshSession() {
    if (this.refreshPromise) return this.refreshPromise;

    this.refreshPromise = (async () => {
      const response = await fetch(`${this.baseURL}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await this.parseResponse(response);

      if (!response.ok || !data.access_token || !data.user) {
        return null;
      }

      this.setSession(data.access_token, data.user);
      return data;
    })().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  async request(endpoint, options = {}, { retryAuth = true } = {}) {
    try {
      const response = await fetch(`${this.baseURL}${endpoint}`, {
        ...options,
        credentials: 'include',
        headers: this.buildHeaders(options),
      });
      const data = await this.parseResponse(response);

      if (response.status === 401 && retryAuth && !options.skipAuthRefresh) {
        const session = await this.refreshSession();
        if (session) {
          return this.request(endpoint, options, { retryAuth: false });
        }

        this.clearSession();
        throw new Error('Your session has expired. Please sign in again.');
      }

      if (!response.ok) {
        throw new Error(data.error || data.message || `Request failed with status ${response.status}`);
      }

      return data;
    } catch (error) {
      if (error instanceof TypeError || error?.message === 'Failed to fetch') {
        throw new Error('Network error: TeaTime could not reach the server. Check your connection and try again.');
      }
      throw error;
    }
  }

  getGoogleAuthURL() {
    return `${this.baseURL}/auth/google`;
  }

  async setUsername(username) {
    return this.request('/auth/set-username', {
      method: 'POST',
      body: JSON.stringify({ username }),
    });
  }

  async logout() {
    try {
      await this.request('/auth/logout', {
        method: 'POST',
        skipAuthRefresh: true,
      }, { retryAuth: false });
    } finally {
      this.clearSession({ notify: false });
    }
  }

  async getMe() {
    return this.request('/users/me');
  }

  async searchUsers(query) {
    return this.request(`/users/search?q=${encodeURIComponent(query)}`);
  }

  async updateProfile(displayName, avatarUrl) {
    return this.request('/users/me', {
      method: 'PUT',
      body: JSON.stringify({ display_name: displayName, avatar_url: avatarUrl }),
    });
  }

  async updatePreferences(showOnlineStatus, readReceiptsEnabled) {
    return this.request('/users/me/preferences', {
      method: 'PATCH',
      body: JSON.stringify({
        show_online_status: showOnlineStatus,
        read_receipts_enabled: readReceiptsEnabled,
      }),
    });
  }

  async deleteAccount() {
    return this.request('/users/me', { method: 'DELETE' });
  }

  // E2EE device directory
  async registerDevice(device) {
    return this.request('/devices', {
      method: 'POST',
      body: JSON.stringify(device),
    });
  }

  async getMyDevices() {
    return this.request('/devices');
  }

  async getUserDevices(userId) {
    return this.request(`/users/${encodeURIComponent(userId)}/devices`);
  }

  async getDevice(deviceId) {
    return this.request(`/devices/${encodeURIComponent(deviceId)}`);
  }

  async revokeDevice(deviceId) {
    return this.request(`/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  }

  async getConversations() {
    return this.request('/conversations');
  }

  async getConversation(conversationId) {
    return this.request(`/conversations/${conversationId}`);
  }

  async createConversation(type, memberIds, title = null) {
    return this.request('/conversations', {
      method: 'POST',
      body: JSON.stringify({ type, member_ids: memberIds, title }),
    });
  }

  // `changes` may carry { title } and/or { description }; omitted fields are left unchanged.
  async updateConversation(conversationId, changes) {
    const body = typeof changes === 'string' ? { title: changes } : changes;
    return this.request(`/conversations/${conversationId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  async updateMemberRole(conversationId, userId, role) {
    return this.request(`/conversations/${conversationId}/members/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
  }

  async blockUser(username) {
    return this.request(`/blocks/${encodeURIComponent(username)}`, { method: 'POST' });
  }

  async unblockUser(username) {
    return this.request(`/blocks/${encodeURIComponent(username)}`, { method: 'DELETE' });
  }

  async addMember(conversationId, userId) {
    return this.request(`/conversations/${conversationId}/members`, {
      method: 'POST',
      body: JSON.stringify({ user_id: userId }),
    });
  }

  async removeMember(conversationId, userId) {
    return this.request(`/conversations/${conversationId}/members/${userId}`, { method: 'DELETE' });
  }

  async getMessages(conversationId, before = null, limit = 50) {
    let url = `/conversations/${conversationId}/messages?limit=${limit}`;
    if (before) url += `&before=${encodeURIComponent(before)}`;
    return this.request(url);
  }

  async archiveConversation(conversationId) {
    return this.request(`/conversations/${conversationId}/archive`, { method: 'POST' });
  }

  async unarchiveConversation(conversationId) {
    return this.request(`/conversations/${conversationId}/unarchive`, { method: 'POST' });
  }

  async getArchivedConversations() {
    return this.request('/conversations?archived=true');
  }

  async starMessage(messageId) {
    return this.request(`/messages/${messageId}/star`, { method: 'POST' });
  }

  async unstarMessage(messageId) {
    return this.request(`/messages/${messageId}/star`, { method: 'DELETE' });
  }

  async deleteMessage(messageId) {
    return this.request(`/messages/${messageId}`, { method: 'DELETE' });
  }

  async getStarredMessages(limit = 50) {
    return this.request(`/messages/starred?limit=${limit}`);
  }

  async searchMessages(conversationId, query, limit = 50) {
    return this.request(`/conversations/${conversationId}/messages/search?q=${encodeURIComponent(query)}&limit=${limit}`);
  }

  async searchAllMessages(query, limit = 50) {
    return this.request(`/messages/search?q=${encodeURIComponent(query)}&limit=${limit}`);
  }

  async markConversationRead(conversationId, messageId = null) {
    return this.request(`/conversations/${conversationId}/read`, {
      method: 'POST',
      body: JSON.stringify({ message_id: messageId }),
    });
  }

  async markAllConversationsRead() {
    return this.request('/conversations/mark-all-read', { method: 'POST' });
  }

  async getCallHistory(limit = 50, offset = 0) {
    return this.request(`/calls?limit=${limit}&offset=${offset}`);
  }

  async getCall(callId) {
    return this.request(`/calls/${callId}`);
  }

  async getMissedCallCount() {
    return this.request('/calls/missed/count');
  }

  async createCall(conversationId, callType = 'video') {
    return this.request('/calls', {
      method: 'POST',
      body: JSON.stringify({ conversation_id: conversationId, call_type: callType }),
    });
  }

  async updateCall(callId, status) {
    return this.request(`/calls/${callId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  }
}

export const API_BASE_URL = API_BASE;
export default new ApiService();
