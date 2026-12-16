import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('UploadService', () => {
  let UploadService;
  let fetchSpy;

  function fetchResponse(data, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(data) };
  }

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    ({ UploadService } = await import('../upload.js'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('refreshes an expired access token before retrying an upload call', async () => {
    localStorage.setItem('token', 'expired');
    fetchSpy
      .mockResolvedValueOnce(fetchResponse({ error: 'invalid or expired token' }, 401))
      .mockResolvedValueOnce(fetchResponse({ access_token: 'fresh', user: { id: 'u1' } }))
      .mockResolvedValueOnce(fetchResponse({ status: 'completed' }));

    await expect(UploadService.completeUpload('att-1')).resolves.toEqual({ status: 'completed' });

    const retry = fetchSpy.mock.calls[2];
    expect(retry[0]).toContain('/uploads/complete');
    expect(retry[1].headers.Authorization).toBe('Bearer fresh');
  });

  it('accepts any file type when the upload is end-to-end encrypted', () => {
    const zip = new File(['x'], 'archive.zip', { type: 'application/zip' });
    expect(UploadService.validateFile(zip).valid).toBe(false);
    expect(UploadService.validateFile(zip, undefined, { encrypted: true }).valid).toBe(true);
  });
});
