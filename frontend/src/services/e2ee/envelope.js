import {
  E2EEError,
  MAX_ENVELOPE_BYTES,
  PROTOCOL_ALGORITHM,
  PROTOCOL_PREFIX,
  PROTOCOL_VERSION,
  base64UrlToBytes,
  bytesToBase64Url,
  contentAAD,
  cryptoAPI,
  deriveWrappingKey,
  importSigningPublicKey,
  normalizedPublicJWK,
  randomUUID,
  signingPayload,
  stableStringify,
  textDecoder,
  textEncoder,
  validatePublicDevice,
  wrappingAAD,
} from './primitives'

export async function encryptPayloadForDevices({
  identity,
  conversationId,
  senderUserId,
  recipientDevices,
  payload,
  now = new Date(),
}) {
  if (!identity?.encryptionPrivateKey || !identity?.signingPrivateKey) {
    throw new E2EEError('identity_missing', 'This device has no encryption identity.')
  }

  const validatedDevices = await Promise.all(recipientDevices.map((device) => validatePublicDevice(device)))
  const uniqueDevices = [...new Map(validatedDevices.map((device) => [device.id, device])).values()]
  if (uniqueDevices.length === 0) {
    throw new E2EEError('recipient_unavailable', 'No encrypted recipient device is available.')
  }

  const crypto = cryptoAPI()
  const clientMessageId = randomUUID()
  const ephemeralKeys = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  )
  const ephemeralPublicKey = normalizedPublicJWK(
    await crypto.subtle.exportKey('jwk', ephemeralKeys.publicKey),
  )

  const contentKeyBytes = crypto.getRandomValues(new Uint8Array(32))
  const contentKey = await crypto.subtle.importKey(
    'raw',
    contentKeyBytes,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  )
  const contentIV = crypto.getRandomValues(new Uint8Array(12))

  const envelope = {
    v: PROTOCOL_VERSION,
    alg: PROTOCOL_ALGORITHM,
    conversation_id: conversationId,
    client_message_id: clientMessageId,
    sender_user_id: senderUserId,
    sender_device_id: identity.deviceId,
    sender_key_fingerprint: identity.keyFingerprint,
    sent_at: now.toISOString(),
    ephemeral_public_key: ephemeralPublicKey,
    content_iv: bytesToBase64Url(contentIV),
    ciphertext: '',
    recipients: [],
  }

  const encryptedContent = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: contentIV,
      additionalData: contentAAD(envelope),
      tagLength: 128,
    },
    contentKey,
    textEncoder.encode(stableStringify(payload)),
  )
  envelope.ciphertext = bytesToBase64Url(encryptedContent)

  envelope.recipients = await Promise.all(uniqueDevices.map(async (device) => {
    const wrappingKey = await deriveWrappingKey(
      ephemeralKeys.privateKey,
      device.encryption_public_key,
      `teatime-e2ee-v1:${conversationId}:${clientMessageId}`,
      `wrap:${identity.deviceId}:${device.id}`,
    )
    const wrapIV = crypto.getRandomValues(new Uint8Array(12))
    const wrappedKey = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: wrapIV,
        additionalData: wrappingAAD(envelope, device.id),
        tagLength: 128,
      },
      wrappingKey,
      contentKeyBytes,
    )
    return {
      device_id: device.id,
      wrap_iv: bytesToBase64Url(wrapIV),
      wrapped_key: bytesToBase64Url(wrappedKey),
    }
  }))
  envelope.recipients.sort((left, right) => left.device_id.localeCompare(right.device_id))

  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.signingPrivateKey,
    signingPayload(envelope),
  )

  const signedEnvelope = { ...envelope, signature: bytesToBase64Url(signature) }
  const encoded = textEncoder.encode(JSON.stringify(signedEnvelope))
  if (encoded.byteLength > MAX_ENVELOPE_BYTES) {
    throw new E2EEError('message_too_large', 'The encrypted message envelope is too large to send.')
  }
  return `${PROTOCOL_PREFIX}${bytesToBase64Url(encoded)}`
}

export async function decryptEnvelopeWithIdentity({ identity, envelope, senderDevice }) {
  const trustedSender = await validatePublicDevice(senderDevice, { allowRevoked: true })
  if (trustedSender.id !== envelope.sender_device_id || trustedSender.user_id !== envelope.sender_user_id) {
    throw new E2EEError('sender_mismatch', 'Encrypted message sender identity does not match its envelope.')
  }
  if (trustedSender.key_fingerprint !== envelope.sender_key_fingerprint) {
    throw new E2EEError('fingerprint_mismatch', 'The sender key fingerprint changed unexpectedly.')
  }

  const signingPublicKey = await importSigningPublicKey(trustedSender.signing_public_key)
  const verified = await cryptoAPI().subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingPublicKey,
    base64UrlToBytes(envelope.signature),
    signingPayload(envelope),
  )
  if (!verified) {
    throw new E2EEError('signature_invalid', 'The encrypted message signature is invalid.')
  }

  const recipient = envelope.recipients.find((item) => item.device_id === identity.deviceId)
  if (!recipient) {
    throw new E2EEError(
      'not_for_device',
      'This message was encrypted before this device was linked, so it cannot be decrypted here.',
    )
  }

  const wrappingKey = await deriveWrappingKey(
    identity.encryptionPrivateKey,
    envelope.ephemeral_public_key,
    `teatime-e2ee-v1:${envelope.conversation_id}:${envelope.client_message_id}`,
    `wrap:${envelope.sender_device_id}:${identity.deviceId}`,
  )

  let contentKeyBytes
  try {
    contentKeyBytes = await cryptoAPI().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64UrlToBytes(recipient.wrap_iv),
        additionalData: wrappingAAD(envelope, identity.deviceId),
        tagLength: 128,
      },
      wrappingKey,
      base64UrlToBytes(recipient.wrapped_key),
    )
  } catch (error) {
    throw new E2EEError('unwrap_failed', 'TeaTime could not unlock this message for the current device.', error)
  }

  const contentKey = await cryptoAPI().subtle.importKey(
    'raw',
    contentKeyBytes,
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  )

  let plaintext
  try {
    plaintext = await cryptoAPI().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64UrlToBytes(envelope.content_iv),
        additionalData: contentAAD(envelope),
        tagLength: 128,
      },
      contentKey,
      base64UrlToBytes(envelope.ciphertext),
    )
  } catch (error) {
    throw new E2EEError('decrypt_failed', 'Encrypted message authentication failed.', error)
  }

  try {
    return JSON.parse(textDecoder.decode(plaintext))
  } catch (error) {
    throw new E2EEError('invalid_plaintext', 'Decrypted message content is invalid.', error)
  }
}
