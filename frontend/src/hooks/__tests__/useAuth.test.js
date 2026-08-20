import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuth } from '../useAuth';
import api from '../../services/api';

vi.mock('../../services/api', () => ({
  default: {
    logout: vi.fn().mockResolvedValue({}),
  },
}));

describe('useAuth', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('starts unauthenticated and finishes initialization', () => {
    const { result } = renderHook(() => useAuth());
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it('restores a complete session from localStorage', () => {
    const storedUser = { id: '123', username: 'tester' };
    localStorage.setItem('token', 'test-jwt');
    localStorage.setItem('user', JSON.stringify(storedUser));

    const { result } = renderHook(() => useAuth());

    expect(result.current.token).toBe('test-jwt');
    expect(result.current.user).toEqual(storedUser);
    expect(result.current.isAuthenticated).toBe(true);
  });

  it('login() updates state and persists the session', () => {
    const { result } = renderHook(() => useAuth());
    const newUser = { id: '456', username: 'alice' };

    act(() => result.current.login('new-jwt', newUser));

    expect(result.current.token).toBe('new-jwt');
    expect(result.current.user).toEqual(newUser);
    expect(result.current.isAuthenticated).toBe(true);
    expect(localStorage.getItem('token')).toBe('new-jwt');
    expect(JSON.parse(localStorage.getItem('user'))).toEqual(newUser);
  });

  it('logout() clears the UI immediately and revokes the server session', () => {
    const { result } = renderHook(() => useAuth());
    act(() => result.current.login('jwt', { id: '1', username: 'bob' }));

    act(() => result.current.logout());

    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(api.logout).toHaveBeenCalledTimes(1);
  });

  it('clears corrupted localStorage instead of crashing the application', () => {
    localStorage.setItem('token', 'valid-jwt');
    localStorage.setItem('user', 'not-valid-json{{{');

    const { result } = renderHook(() => useAuth());

    expect(result.current.isAuthenticated).toBe(false);
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
  });

  it('rejects a half-session with only one stored value', () => {
    localStorage.setItem('token', 'orphan-token');

    const { result } = renderHook(() => useAuth());

    expect(result.current.isAuthenticated).toBe(false);
    expect(localStorage.getItem('token')).toBeNull();
  });

  it('applies access-token rotation events without remounting the app', () => {
    const { result } = renderHook(() => useAuth());
    const refreshedUser = { id: '1', username: 'fresh' };

    act(() => {
      window.dispatchEvent(new CustomEvent('auth:refreshed', {
        detail: { access_token: 'fresh-token', user: refreshedUser },
      }));
    });

    expect(result.current.token).toBe('fresh-token');
    expect(result.current.user).toEqual(refreshedUser);
    expect(result.current.isAuthenticated).toBe(true);
  });

  it('clears state on auth expiration events', () => {
    const { result } = renderHook(() => useAuth());
    act(() => result.current.login('jwt', { id: '1', username: 'bob' }));

    act(() => window.dispatchEvent(new CustomEvent('auth:expired')));

    expect(result.current.isAuthenticated).toBe(false);
  });
});
