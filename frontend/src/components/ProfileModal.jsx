import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  MessageSquare,
  RefreshCw,
  Shield,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import api from '../services/api';
import e2ee from '../services/e2ee';

function formatFingerprint(value) {
  return String(value || '').match(/.{1,4}/g)?.join(' ') || '';
}

function formatDeviceTime(value) {
  if (!value) return 'Unknown';
  return new Date(value).toLocaleString();
}

export default function ProfileModal({ isOpen, onClose, user, onLogout, onProfileUpdated }) {
  const [activeTab, setActiveTab] = useState('profile');
  const [displayName, setDisplayName] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [showOnlineStatus, setShowOnlineStatus] = useState(true);
  const [readReceiptsEnabled, setReadReceiptsEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [copied, setCopied] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [devices, setDevices] = useState([]);
  const [localDevice, setLocalDevice] = useState(null);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [revokingDevice, setRevokingDevice] = useState(null);

  useEffect(() => {
    if (isOpen && user) {
      setDisplayName(user.display_name || '');
      setAvatarUrl(user.avatar_url || '');
      setShowOnlineStatus(user.show_online_status ?? true);
      setReadReceiptsEnabled(user.read_receipts_enabled ?? true);
      setError('');
      setSuccess('');
      setShowDeleteConfirm(false);
    }
  }, [isOpen, user]);

  const loadDevices = useCallback(async () => {
    if (!isOpen) return;
    setDevicesLoading(true);
    setError('');
    try {
      const [response, current] = await Promise.all([
        api.getMyDevices(),
        e2ee.getLocalDeviceInfo(),
      ]);
      setDevices(response.devices || []);
      setLocalDevice(current);
    } catch (loadError) {
      setError(loadError.message || 'Failed to load encrypted devices');
    } finally {
      setDevicesLoading(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && activeTab === 'devices') void loadDevices();
  }, [activeTab, isOpen, loadDevices]);

  const handleSaveProfile = async () => {
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await api.updateProfile(displayName, avatarUrl);
      setSuccess('Profile updated successfully');
      await onProfileUpdated?.();
    } catch (saveError) {
      setError(saveError.message || 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  const handleSavePreferences = async () => {
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await api.updatePreferences(showOnlineStatus, readReceiptsEnabled);
      setSuccess('Preferences updated successfully');
      await onProfileUpdated?.();
    } catch (saveError) {
      setError(saveError.message || 'Failed to update preferences');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyUserId = async () => {
    await navigator.clipboard.writeText(user.id);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleRevokeDevice = async (device) => {
    if (device.id === localDevice?.id || device.revoked_at) return;
    const confirmed = window.confirm(
      `Revoke “${device.device_name}”? It will stop receiving future encrypted messages.`,
    );
    if (!confirmed) return;

    setRevokingDevice(device.id);
    setError('');
    try {
      await e2ee.revokeDevice(device.id);
      setSuccess(`${device.device_name} was revoked`);
      await loadDevices();
    } catch (revokeError) {
      setError(revokeError.message || 'Failed to revoke device');
    } finally {
      setRevokingDevice(null);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    setError('');
    try {
      await api.deleteAccount();
      onLogout();
    } catch (deleteError) {
      setError(deleteError.message || 'Failed to delete account');
      setDeleting(false);
    }
  };

  if (!isOpen) return null;

  const tabs = [
    { id: 'profile', label: 'Profile', icon: User },
    { id: 'privacy', label: 'Privacy', icon: Shield },
    { id: 'devices', label: 'Devices', icon: KeyRound },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-card border border-border rounded-xl shadow-xl w-full max-w-lg mx-4 max-h-[88vh] flex flex-col">
        <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
          <button
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-secondary transition-colors"
            type="button"
            aria-label="Close settings"
          >
            <X className="w-5 h-5" />
          </button>
          <h2 className="text-lg font-semibold">Settings</h2>
        </div>

        <div className="flex border-b border-border">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex-1 px-2 py-3 text-sm font-medium transition-colors ${
                activeTab === id
                  ? 'text-primary border-b-2 border-primary'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
              type="button"
            >
              <Icon className="w-4 h-4 inline-block mr-1.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {error && (
            <div className="p-3 bg-destructive/10 text-destructive rounded-lg text-sm">{error}</div>
          )}
          {success && (
            <div className="p-3 bg-green-500/10 text-green-500 rounded-lg text-sm">{success}</div>
          )}

          {activeTab === 'profile' && (
            <>
              <div className="flex items-center gap-4 p-4 bg-secondary/50 rounded-lg">
                <Avatar className="w-16 h-16">
                  <AvatarImage src={avatarUrl || user?.avatar_url} alt={user?.username} />
                  <AvatarFallback className="bg-primary/10 text-primary text-xl">
                    {user?.username?.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div>
                  <div className="font-semibold text-lg">{displayName || user?.username}</div>
                  <div className="text-sm text-muted-foreground">@{user?.username}</div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-muted-foreground">User ID</label>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-3 py-2 bg-secondary rounded-lg text-xs truncate">
                    {user?.id}
                  </code>
                  <button
                    onClick={() => void handleCopyUserId()}
                    className="p-2 rounded-lg hover:bg-secondary transition-colors"
                    title="Copy User ID"
                    type="button"
                  >
                    {copied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-muted-foreground">Display Name</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Enter display name"
                  className="w-full px-3 py-2 bg-secondary rounded-lg text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  maxLength={100}
                />
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-muted-foreground">Avatar URL</label>
                <input
                  type="url"
                  value={avatarUrl}
                  onChange={(event) => setAvatarUrl(event.target.value)}
                  placeholder="https://example.com/avatar.jpg"
                  className="w-full px-3 py-2 bg-secondary rounded-lg text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <button
                onClick={() => void handleSaveProfile()}
                disabled={saving}
                className="w-full py-2 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                type="button"
              >
                {saving ? 'Saving...' : 'Save Profile'}
              </button>
            </>
          )}

          {activeTab === 'privacy' && (
            <>
              <div className="flex items-center justify-between p-4 bg-secondary/50 rounded-lg gap-4">
                <div className="flex items-center gap-3">
                  {showOnlineStatus ? (
                    <Eye className="w-5 h-5 text-primary" />
                  ) : (
                    <EyeOff className="w-5 h-5 text-muted-foreground" />
                  )}
                  <div>
                    <div className="font-medium">Show Online Status</div>
                    <div className="text-sm text-muted-foreground">Let others see when you&apos;re online</div>
                  </div>
                </div>
                <button
                  onClick={() => setShowOnlineStatus(!showOnlineStatus)}
                  className={`relative w-12 h-6 rounded-full transition-colors flex-shrink-0 ${
                    showOnlineStatus ? 'bg-primary' : 'bg-secondary'
                  }`}
                  type="button"
                  aria-pressed={showOnlineStatus}
                >
                  <span className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                    showOnlineStatus ? 'translate-x-7' : 'translate-x-1'
                  }`} />
                </button>
              </div>

              <div className="flex items-center justify-between p-4 bg-secondary/50 rounded-lg gap-4">
                <div className="flex items-center gap-3">
                  <MessageSquare className="w-5 h-5 text-primary" />
                  <div>
                    <div className="font-medium">Read Receipts</div>
                    <div className="text-sm text-muted-foreground">Let others see when you read messages</div>
                  </div>
                </div>
                <button
                  onClick={() => setReadReceiptsEnabled(!readReceiptsEnabled)}
                  className={`relative w-12 h-6 rounded-full transition-colors flex-shrink-0 ${
                    readReceiptsEnabled ? 'bg-primary' : 'bg-secondary'
                  }`}
                  type="button"
                  aria-pressed={readReceiptsEnabled}
                >
                  <span className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                    readReceiptsEnabled ? 'translate-x-7' : 'translate-x-1'
                  }`} />
                </button>
              </div>

              <button
                onClick={() => void handleSavePreferences()}
                disabled={saving}
                className="w-full py-2 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                type="button"
              >
                {saving ? 'Saving...' : 'Save Preferences'}
              </button>

              <div className="mt-6 pt-4 border-t border-border">
                <h3 className="text-sm font-medium text-destructive mb-3">Danger Zone</h3>
                {!showDeleteConfirm ? (
                  <button
                    onClick={() => setShowDeleteConfirm(true)}
                    className="w-full flex items-center justify-center gap-2 py-2 border border-destructive text-destructive rounded-lg font-medium hover:bg-destructive/10 transition-colors"
                    type="button"
                  >
                    <Trash2 className="w-4 h-4" />
                    Delete Account
                  </button>
                ) : (
                  <div className="space-y-3 p-3 bg-destructive/10 rounded-lg">
                    <p className="text-sm text-destructive">
                      This permanently deletes your account and all associated data.
                    </p>
                    <div className="flex gap-2">
                      <button
                        onClick={() => setShowDeleteConfirm(false)}
                        className="flex-1 py-2 bg-secondary rounded-lg font-medium hover:bg-secondary/80 transition-colors"
                        type="button"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={() => void handleDeleteAccount()}
                        disabled={deleting}
                        className="flex-1 py-2 bg-destructive text-destructive-foreground rounded-lg font-medium hover:bg-destructive/90 transition-colors disabled:opacity-50"
                        type="button"
                      >
                        {deleting ? 'Deleting...' : 'Confirm Delete'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'devices' && (
            <>
              <div className="rounded-lg border border-border bg-secondary/30 p-3 text-sm text-muted-foreground">
                Every browser or app installation has its own encryption keys. Revoking a lost device removes it from future message fanout.
              </div>

              <div className="flex items-center justify-between">
                <h3 className="font-medium">Encrypted devices</h3>
                <button
                  onClick={() => void loadDevices()}
                  disabled={devicesLoading}
                  className="p-2 rounded-lg hover:bg-secondary transition-colors"
                  type="button"
                  aria-label="Refresh devices"
                >
                  <RefreshCw className={`w-4 h-4 ${devicesLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {devicesLoading && devices.length === 0 ? (
                <div className="py-8 text-center text-sm text-muted-foreground">Loading devices…</div>
              ) : (
                <div className="space-y-3">
                  {devices.map((device) => {
                    const current = device.id === localDevice?.id;
                    const revoked = Boolean(device.revoked_at);
                    return (
                      <div key={device.id} className={`rounded-lg border p-3 ${revoked ? 'border-border opacity-60' : 'border-border bg-secondary/30'}`}>
                        <div className="flex items-start gap-3">
                          <Laptop className="mt-0.5 h-5 w-5 text-muted-foreground" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-medium truncate">{device.device_name}</span>
                              {current && <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">this device</span>}
                              {revoked && <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">revoked</span>}
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">Last seen {formatDeviceTime(device.last_seen_at)}</p>
                            <code className="mt-2 block break-all rounded bg-background/70 p-2 text-[10px] leading-relaxed">
                              {formatFingerprint(device.key_fingerprint)}
                            </code>
                          </div>
                          {!current && !revoked && (
                            <button
                              onClick={() => void handleRevokeDevice(device)}
                              disabled={revokingDevice === device.id}
                              className="p-2 rounded-lg text-destructive hover:bg-destructive/10 disabled:opacity-50"
                              type="button"
                              aria-label={`Revoke ${device.device_name}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {devices.length === 0 && (
                    <div className="py-8 text-center text-sm text-muted-foreground">No encrypted devices found</div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
