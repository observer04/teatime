import api from './api'
import {
  E2EEError,
  PROTOCOL_PREFIX,
  decodeEnvelope,
  fingerprintPublicKeys,
  normalizedPublicJWK,
  validatePublicDevice,
} from './e2ee/primitives'
import { decryptEnvelopeWithIdentity, encryptPayloadForDevices } from './e2ee/envelope'
import { decryptAttachmentBlob, encryptAttachmentFile } from './e2ee/media'
import {
  IDENTITY_STORE,
  TRUST_STORE,
  generateIdentity,
  readStore,
  writeStore,
} from './e2ee/storage'

const DEVICE_CACHE_TTL_MS = 30_000

class E2EEService {
  constructor() {
    this.identity = null
    this.currentUserId = null
    this.initialization = null
    this.deviceCache = new Map()
    this.deviceListCache = new Map()
  }

  async initialize(user) {
    if (!user?.id) throw new E2EEError('identity_missing', 'A signed-in user is required for encrypted messaging.')
    if (this.identity?.userId === user.id) return this.identity
    if (this.initialization && this.currentUserId === user.id) return this.initialization

    this.currentUserId = user.id
    this.initialization = (async () => {
      let identity = await readStore(IDENTITY_STORE, user.id)
      if (!identity) {
        identity = await generateIdentity(user.id)
        await writeStore(IDENTITY_STORE, identity)
      }

      const registered = await api.registerDevice({
        id: identity.deviceId,
        device_name: identity.deviceName,
        encryption_public_key: identity.encryptionPublicKey,
        signing_public_key: identity.signingPublicKey,
        key_fingerprint: identity.keyFingerprint,
      })
      if (registered.key_fingerprint !== identity.keyFingerprint) {
        throw new E2EEError('registration_mismatch', 'The server returned a different device fingerprint.')
      }

      this.identity = identity
      this.deviceCache.set(registered.id, {
        device: registered,
        expiresAt: Date.now() + DEVICE_CACHE_TTL_MS,
      })
      this.deviceListCache.delete(user.id)
      return identity
    })().finally(() => {
      this.initialization = null
    })

    return this.initialization
  }

  async requireIdentity() {
    if (this.identity) return this.identity
    const storedUser = globalThis.localStorage?.getItem('user')
    if (!storedUser) throw new E2EEError('identity_missing', 'Sign in again to initialize encrypted messaging.')

    let user
    try {
      user = JSON.parse(storedUser)
    } catch (error) {
      throw new E2EEError('identity_missing', 'Stored user session is invalid.', error)
    }
    return this.initialize(user)
  }

  async getDevice(deviceId, { refresh = false } = {}) {
    const cached = this.deviceCache.get(deviceId)
    if (!refresh && cached && cached.expiresAt > Date.now()) return cached.device

    const device = await api.getDevice(deviceId)
    this.deviceCache.set(deviceId, {
      device,
      expiresAt: Date.now() + DEVICE_CACHE_TTL_MS,
    })
    return device
  }

  async getUserDevices(userId, { refresh = false } = {}) {
    const cached = this.deviceListCache.get(userId)
    if (!refresh && cached && cached.expiresAt > Date.now()) return cached.devices

    const response = await api.getUserDevices(userId)
    const devices = await Promise.all((response.devices || []).map((device) => validatePublicDevice(device)))
    this.deviceListCache.set(userId, {
      devices,
      expiresAt: Date.now() + DEVICE_CACHE_TTL_MS,
    })
    for (const device of devices) {
      this.deviceCache.set(device.id, {
        device,
        expiresAt: Date.now() + DEVICE_CACHE_TTL_MS,
      })
    }
    return devices
  }

  async rememberTrustedDevice(device) {
    const key = `${device.user_id}:${device.id}`
    const trusted = await readStore(TRUST_STORE, key)
    if (trusted && trusted.fingerprint !== device.key_fingerprint) {
      throw new E2EEError('identity_changed', 'The sender device identity changed. Verify the contact before continuing.')
    }
    if (!trusted) {
      await writeStore(TRUST_STORE, {
        key,
        userId: device.user_id,
        deviceId: device.id,
        fingerprint: device.key_fingerprint,
        trustedAt: new Date().toISOString(),
      })
    }
  }

  async encryptDMMessage({ conversationId, senderUserId, recipientUserId, bodyText = '', attachment = null }) {
    const identity = await this.requireIdentity()
    if (identity.userId !== senderUserId) {
      throw new E2EEError('identity_mismatch', 'The active encryption identity belongs to another account.')
    }

    const [senderDevices, recipientDevices] = await Promise.all([
      this.getUserDevices(senderUserId, { refresh: true }),
      this.getUserDevices(recipientUserId, { refresh: true }),
    ])
    if (recipientDevices.length === 0) {
      throw new E2EEError(
        'recipient_unavailable',
        'This contact has not linked an encrypted TeaTime device yet.',
      )
    }

    return encryptPayloadForDevices({
      identity,
      conversationId,
      senderUserId,
      recipientDevices: [...senderDevices, ...recipientDevices],
      payload: {
        kind: 'chat_message',
        body_text: bodyText,
        attachment,
        sent_at: new Date().toISOString(),
      },
    })
  }

  async decryptMessage(message) {
    let envelope
    try {
      envelope = decodeEnvelope(message?.body_text)
      if (!envelope) return { ...message, is_encrypted: false }
      const identity = await this.requireIdentity()

      if (message.conversation_id && envelope.conversation_id !== message.conversation_id) {
        throw new E2EEError('conversation_mismatch', 'Encrypted message was moved to another conversation.')
      }
      if (message.sender_id && envelope.sender_user_id !== message.sender_id) {
        throw new E2EEError('sender_mismatch', 'Encrypted message sender does not match the server record.')
      }

      const senderDevice = await this.getDevice(envelope.sender_device_id)
      const trustedSender = await validatePublicDevice(senderDevice, { allowRevoked: true })
      if (trustedSender.revoked_at && message.created_at) {
        const revokedAt = new Date(trustedSender.revoked_at).getTime()
        const receivedAt = new Date(message.created_at).getTime()
        if (Number.isFinite(revokedAt) && Number.isFinite(receivedAt) && receivedAt >= revokedAt) {
          throw new E2EEError('sender_revoked', 'This message was sent after its device was revoked.')
        }
      }

      await this.rememberTrustedDevice(trustedSender)
      const plaintext = await decryptEnvelopeWithIdentity({ identity, envelope, senderDevice: trustedSender })
      return {
        ...message,
        body_text: plaintext.body_text || '',
        e2ee_attachment: plaintext.attachment || null,
        is_encrypted: true,
        encryption_verified: true,
        sender_device_id: envelope.sender_device_id,
        sender_key_fingerprint: envelope.sender_key_fingerprint,
        client_message_id: envelope.client_message_id,
      }
    } catch (error) {
      if (!envelope && !message?.body_text?.startsWith(PROTOCOL_PREFIX)) throw error
      const code = error?.code || 'decrypt_failed'
      return {
        ...message,
        body_text: code === 'not_for_device'
          ? '🔒 This message is unavailable on this newly linked device.'
          : '⚠️ TeaTime could not verify or decrypt this message.',
        is_encrypted: true,
        encryption_verified: false,
        decryption_error: code,
      }
    }
  }

  async decryptMessages(messages) {
    return Promise.all((messages || []).map((message) => this.decryptMessage(message)))
  }

  async prepareAttachment(file) {
    await this.requireIdentity()
    return encryptAttachmentFile(file)
  }

  async decryptAttachment(blob, descriptor) {
    await this.requireIdentity()
    return decryptAttachmentBlob(blob, descriptor)
  }

  isEncryptedBody(bodyText) {
    return typeof bodyText === 'string' && bodyText.startsWith(PROTOCOL_PREFIX)
  }

  async getLocalDeviceInfo() {
    const identity = await this.requireIdentity()
    return { id: identity.deviceId, name: identity.deviceName, fingerprint: identity.keyFingerprint }
  }

  async getSecurityInfo(peerUserId) {
    const identity = await this.requireIdentity()
    const [peerDevices, ownResponse] = await Promise.all([
      this.getUserDevices(peerUserId, { refresh: true }),
      api.getMyDevices(),
    ])
    return {
      enabled: peerDevices.length > 0,
      localDeviceId: identity.deviceId,
      localFingerprint: identity.keyFingerprint,
      ownDevices: (ownResponse.devices || []).map((device) => ({
        id: device.id,
        name: device.device_name,
        fingerprint: device.key_fingerprint,
        createdAt: device.created_at,
        lastSeenAt: device.last_seen_at,
        revokedAt: device.revoked_at || null,
        current: device.id === identity.deviceId,
      })),
      peerDevices: peerDevices.map((device) => ({
        id: device.id,
        name: device.device_name,
        fingerprint: device.key_fingerprint,
      })),
      protocol: 'TeaTime E2EE v1',
      manuallyVerified: false,
    }
  }

  async revokeDevice(deviceId) {
    const identity = await this.requireIdentity()
    if (deviceId === identity.deviceId) {
      throw new E2EEError('current_device', 'Revoke the current device from another linked device.')
    }
    await api.revokeDevice(deviceId)
    this.deviceCache.delete(deviceId)
    this.deviceListCache.delete(identity.userId)
  }
}

export {
  E2EEError,
  PROTOCOL_PREFIX,
  decodeEnvelope,
  decryptAttachmentBlob,
  decryptEnvelopeWithIdentity,
  encryptAttachmentFile,
  encryptPayloadForDevices,
  fingerprintPublicKeys,
  generateIdentity,
  normalizedPublicJWK,
}

export default new E2EEService()
