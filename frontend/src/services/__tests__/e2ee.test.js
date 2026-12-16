import { webcrypto } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  decodeEnvelope,
  decryptAttachmentBlob,
  decryptEnvelopeWithIdentity,
  encryptAttachmentFile,
  encryptPayloadForDevices,
  generateIdentity,
} from '../e2ee'

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
  }
})

function publicDevice(identity, userId) {
  return {
    id: identity.deviceId,
    user_id: userId,
    device_name: identity.deviceName,
    encryption_public_key: identity.encryptionPublicKey,
    signing_public_key: identity.signingPublicKey,
    key_fingerprint: identity.keyFingerprint,
    created_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
    revoked_at: null,
  }
}

describe('TeaTime E2EE v1 primitives', () => {
  it('encrypts one signed envelope for every recipient device', async () => {
    const alice = await generateIdentity('alice')
    const bobPhone = await generateIdentity('bob')
    const bobBrowser = await generateIdentity('bob')

    const encoded = await encryptPayloadForDevices({
      identity: alice,
      conversationId: 'conversation-1',
      senderUserId: 'alice',
      recipientDevices: [
        publicDevice(alice, 'alice'),
        publicDevice(bobPhone, 'bob'),
        publicDevice(bobBrowser, 'bob'),
      ],
      payload: { kind: 'chat_message', body_text: 'secret tea' },
    })

    expect(encoded.startsWith('TT1.')).toBe(true)
    const envelope = decodeEnvelope(encoded)
    expect(envelope.recipients).toHaveLength(3)

    await expect(decryptEnvelopeWithIdentity({
      identity: bobPhone,
      envelope,
      senderDevice: publicDevice(alice, 'alice'),
    })).resolves.toEqual({ kind: 'chat_message', body_text: 'secret tea' })

    await expect(decryptEnvelopeWithIdentity({
      identity: bobBrowser,
      envelope,
      senderDevice: publicDevice(alice, 'alice'),
    })).resolves.toEqual({ kind: 'chat_message', body_text: 'secret tea' })
  })

  it('rejects ciphertext or metadata tampering before exposing plaintext', async () => {
    const alice = await generateIdentity('alice')
    const bob = await generateIdentity('bob')
    const encoded = await encryptPayloadForDevices({
      identity: alice,
      conversationId: 'conversation-1',
      senderUserId: 'alice',
      recipientDevices: [publicDevice(bob, 'bob')],
      payload: { kind: 'chat_message', body_text: 'untouched' },
    })

    const envelope = decodeEnvelope(encoded)
    envelope.ciphertext = `${envelope.ciphertext.slice(0, -1)}${envelope.ciphertext.endsWith('A') ? 'B' : 'A'}`

    await expect(decryptEnvelopeWithIdentity({
      identity: bob,
      envelope,
      senderDevice: publicDevice(alice, 'alice'),
    })).rejects.toMatchObject({ code: 'signature_invalid' })
  })

  it('does not decrypt on a device absent from the recipient fanout', async () => {
    const alice = await generateIdentity('alice')
    const bob = await generateIdentity('bob')
    const mallory = await generateIdentity('mallory')
    const envelope = decodeEnvelope(await encryptPayloadForDevices({
      identity: alice,
      conversationId: 'conversation-1',
      senderUserId: 'alice',
      recipientDevices: [publicDevice(bob, 'bob')],
      payload: { body_text: 'for bob only' },
    }))

    await expect(decryptEnvelopeWithIdentity({
      identity: mallory,
      envelope,
      senderDevice: publicDevice(alice, 'alice'),
    })).rejects.toMatchObject({ code: 'not_for_device' })
  })

  it('encrypts attachment bytes and authenticates their private metadata', async () => {
    const original = new File(
      [new TextEncoder().encode('voice-note-bytes')],
      'voice-note.webm',
      { type: 'audio/webm' },
    )

    const encrypted = await encryptAttachmentFile(original)
    expect(encrypted.file.name.endsWith('.ttenc')).toBe(true)
    expect(encrypted.file.type).toBe('application/octet-stream')
    expect(await encrypted.file.text()).not.toContain('voice-note-bytes')

    const decrypted = await decryptAttachmentBlob(encrypted.file, encrypted.descriptor)
    expect(decrypted.type).toBe('audio/webm')
    expect(await decrypted.text()).toBe('voice-note-bytes')

    const tamperedDescriptor = { ...encrypted.descriptor, filename: 'different.webm' }
    await expect(decryptAttachmentBlob(encrypted.file, tamperedDescriptor))
      .rejects.toMatchObject({ code: 'attachment_decrypt_failed' })
  })
})
