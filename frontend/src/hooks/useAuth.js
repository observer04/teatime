import React from 'react';
import api from '../services/api';

function readStoredUser() {
  const storedUser = localStorage.getItem('user');
  if (!storedUser) return null;

  try {
    return JSON.parse(storedUser);
  } catch {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    return null;
  }
}

export function useAuth() {
  const [user, setUser] = React.useState(null);
  const [token, setToken] = React.useState(null);
  const [loading, setLoading] = React.useState(true);

  const applySession = React.useCallback((accessToken, nextUser) => {
    if (!accessToken || !nextUser) return;

    setToken(accessToken);
    setUser(nextUser);
    localStorage.setItem('token', accessToken);
    localStorage.setItem('user', JSON.stringify(nextUser));
  }, []);

  const clearSession = React.useCallback(() => {
    setToken(null);
    setUser(null);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
  }, []);

  React.useEffect(() => {
    const storedToken = localStorage.getItem('token');
    const storedUser = readStoredUser();

    if (storedToken && storedUser) {
      setToken(storedToken);
      setUser(storedUser);
    } else if (storedToken || storedUser) {
      // Never leave a half-session behind. A partial session made the old UI
      // appear logged in while every protected request failed.
      localStorage.removeItem('token');
      localStorage.removeItem('user');
    }

    setLoading(false);
  }, []);

  React.useEffect(() => {
    const handleRefreshed = (event) => {
      const accessToken = event.detail?.access_token;
      const refreshedUser = event.detail?.user;
      if (accessToken && refreshedUser) {
        applySession(accessToken, refreshedUser);
      }
    };

    const handleExpired = () => clearSession();

    window.addEventListener('auth:refreshed', handleRefreshed);
    window.addEventListener('auth:expired', handleExpired);
    return () => {
      window.removeEventListener('auth:refreshed', handleRefreshed);
      window.removeEventListener('auth:expired', handleExpired);
    };
  }, [applySession, clearSession]);

  const login = React.useCallback((newToken, newUser) => {
    applySession(newToken, newUser);
  }, [applySession]);

  const logout = React.useCallback(() => {
    // Clear the screen immediately. Cookie revocation happens best-effort and
    // must not leave the user trapped in the app during a network outage.
    clearSession();
    void api.logout().catch(() => {});
  }, [clearSession]);

  return {
    user,
    token,
    loading,
    login,
    logout,
    isAuthenticated: Boolean(user && token),
  };
}
