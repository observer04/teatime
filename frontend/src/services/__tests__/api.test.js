import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('ApiService', () => {
  let apiService;
  let fetchSpy;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const mod = await import('../../services/api.js');
    apiService = mod.default;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function fetchResponse(data, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(data),
    };
  }

  function mockFetchResponse(data, status = 200) {
    fetchSpy.mockResolvedValueOnce(fetchResponse(data, status));
  }

  it('attaches the Authorization header when a token is stored', async () => {
    localStorage.setItem('token', 'my-jwt');
    mockFetchResponse({ id: '1', username: 'test' });

    await apiService.getMe();

    const [, options] = fetchSpy.mock.calls[0];
    expect(options.headers.Authorization).toBe('Bearer my-jwt');
  });

  it('does not attach Authorization without a token', async () => {
    mockFetchResponse({ id: '1' });

    await apiService.getMe();

    const [, options] = fetchSpy.mock.calls[0];
    expect(options.headers.Authorization).toBeUndefined();
  });

  it('throws the server error for non-OK responses', async () => {
    localStorage.setItem('token', 'jwt');
    mockFetchResponse({ error: 'not found' }, 404);

    await expect(apiService.getCall('bad-id')).rejects.toThrow('not found');
  });

  it('refreshes an expired access token and retries the original request', async () => {
    localStorage.setItem('token', 'expired-jwt');
    localStorage.setItem('user', JSON.stringify({ id: '1' }));

    mockFetchResponse({ error: 'expired' }, 401);
    mockFetchResponse({
      access_token: 'fresh-jwt',
      user: { id: '1', username: 'tea' },
    });
    mockFetchResponse({ id: '1', username: 'tea' });

    const result = await apiService.getMe();

    expect(result.username).toBe('tea');
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[1][0]).toContain('/auth/refresh');
    expect(fetchSpy.mock.calls[2][1].headers.Authorization).toBe('Bearer fresh-jwt');
    expect(localStorage.getItem('token')).toBe('fresh-jwt');
  });

  it('uses one refresh request for concurrent 401 responses', async () => {
    localStorage.setItem('token', 'expired-jwt');
    localStorage.setItem('user', JSON.stringify({ id: '1' }));

    let refreshCalls = 0;
    fetchSpy.mockImplementation(async (url, options = {}) => {
      if (url.includes('/auth/refresh')) {
        refreshCalls += 1;
        await Promise.resolve();
        return fetchResponse({
          access_token: 'fresh-jwt',
          user: { id: '1', username: 'tea' },
        });
      }

      if (options.headers.Authorization === 'Bearer expired-jwt') {
        return fetchResponse({ error: 'expired' }, 401);
      }

      return fetchResponse({ ok: true });
    });

    const results = await Promise.all([
      apiService.getMe(),
      apiService.getConversations(),
    ]);

    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(refreshCalls).toBe(1);
  });

  it('clears the session only when refresh credentials are invalid', async () => {
    localStorage.setItem('token', 'expired-jwt');
    localStorage.setItem('user', JSON.stringify({ id: '1' }));
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

    mockFetchResponse({ error: 'expired' }, 401);
    mockFetchResponse({ error: 'invalid refresh token' }, 401);

    await expect(apiService.getMe()).rejects.toThrow(/session has expired/i);

    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'auth:expired' }));
  });

  it('keeps the session when refresh fails because the network is offline', async () => {
    localStorage.setItem('token', 'expired-jwt');
    localStorage.setItem('user', JSON.stringify({ id: '1' }));

    mockFetchResponse({ error: 'expired' }, 401);
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(apiService.getMe()).rejects.toThrow('Network error');
    expect(localStorage.getItem('token')).toBe('expired-jwt');
    expect(localStorage.getItem('user')).not.toBeNull();
  });

  it('getConversations() requests /conversations', async () => {
    mockFetchResponse([]);
    await apiService.getConversations();
    expect(fetchSpy.mock.calls[0][0]).toContain('/conversations');
  });

  it('createConversation() sends type, member_ids, and title', async () => {
    mockFetchResponse({ id: 'conv-1' });
    await apiService.createConversation('dm', ['user-2'], null);

    const [, options] = fetchSpy.mock.calls[0];
    expect(JSON.parse(options.body)).toEqual({
      type: 'dm',
      member_ids: ['user-2'],
      title: null,
    });
  });

  it('getMessages() includes pagination parameters', async () => {
    mockFetchResponse([]);
    await apiService.getMessages('conv-1', '2025-01-01T00:00:00Z', 25);

    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain('/conversations/conv-1/messages');
    expect(url).toContain('limit=25');
    expect(url).toContain('before=');
  });

  it('getCallHistory() includes limit and offset', async () => {
    mockFetchResponse([]);
    await apiService.getCallHistory(10, 5);
    expect(fetchSpy.mock.calls[0][0]).toContain('/calls?limit=10&offset=5');
  });

  it('getCall() fetches one call', async () => {
    mockFetchResponse({ id: 'call-1', status: 'ended' });
    const result = await apiService.getCall('call-1');
    expect(fetchSpy.mock.calls[0][0]).toContain('/calls/call-1');
    expect(result.status).toBe('ended');
  });

  it('getMissedCallCount() requests the missed-count endpoint', async () => {
    mockFetchResponse({ count: 3 });
    const result = await apiService.getMissedCallCount();
    expect(result.count).toBe(3);
  });

  it('createCall() sends conversation_id and call_type', async () => {
    mockFetchResponse({ id: 'call-2' });
    await apiService.createCall('conv-1', 'audio');

    const [, options] = fetchSpy.mock.calls[0];
    expect(JSON.parse(options.body)).toEqual({
      conversation_id: 'conv-1',
      call_type: 'audio',
    });
  });

  it('updateCall() PATCHes the call status', async () => {
    mockFetchResponse({});
    await apiService.updateCall('call-1', 'ended');

    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toContain('/calls/call-1');
    expect(options.method).toBe('PATCH');
    expect(JSON.parse(options.body).status).toBe('ended');
  });

  it('searchMessages() encodes the query and limit', async () => {
    mockFetchResponse([]);
    await apiService.searchMessages('conv-1', 'hello world', 25);

    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain('search?q=hello%20world');
    expect(url).toContain('limit=25');
  });

  it('starMessage() POSTs to the star endpoint', async () => {
    mockFetchResponse({});
    await apiService.starMessage('msg-1');

    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toContain('/messages/msg-1/star');
    expect(options.method).toBe('POST');
  });

  it('archiveConversation() POSTs to the archive endpoint', async () => {
    mockFetchResponse({});
    await apiService.archiveConversation('conv-1');

    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toContain('/conversations/conv-1/archive');
    expect(options.method).toBe('POST');
  });

  it('throws a user-friendly network error', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(apiService.getConversations()).rejects.toThrow('Network error');
  });
});
