export const PROTOCOL_PREFIX = 'TT1.'
export const PROTOCOL_VERSION = 1
export const PROTOCOL_ALGORITHM = 'P256-HKDF-SHA256-A256GCM'
export const MAX_ENVELOPE_BYTES = 7 * 1024
export const textEncoder = new TextEncoder()
export const textDecoder = new TextDecoder()

export class E2EEError extends Error {
  constructor(code, message, cause) {
    super(message)
    this.name = 'E2EEError'
    this.code = code
    this.cause = cause
  }
}

export function cryptoAPI() {
  const value = globalThis.crypto
  if (!value?.subtle || !value.getRandomValues) {
    throw new E2EEError(
      'unsupported',
      'This browser does not provide the Web Crypto APIs required for encrypted messaging.',
    )
  }
  return value
}

export function randomUUID() {
  const crypto = cryptoAPI()
  if (crypto.randomUUID) return crypto.randomUUID()

  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function bytesToBase64Url(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function base64UrlToBytes(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new E2EEError('invalid_envelope', 'Encrypted payload contains invalid base64 data.')
  }
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  let binary
  try {
    binary = atob(padded)
  } catch (error) {
    throw new E2EEError('invalid_envelope', 'Encrypted payload contains invalid base64 data.', error)
  }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function bytesToHex(value) {
  return [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`

  return `{${Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(',')}}`
}

export function normalizedPublicJWK(jwk) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y || jwk.d) {
    throw new E2EEError('invalid_public_key', 'TeaTime received an invalid P-256 public key.')
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true }
}

export async function fingerprintPublicKeys(encryptionPublicKey, signingPublicKey) {
  const digest = await cryptoAPI().subtle.digest(
    'SHA-256',
    textEncoder.encode(stableStringify({
      encryption: normalizedPublicJWK(encryptionPublicKey),
      signing: normalizedPublicJWK(signingPublicKey),
    })),
  )
  return bytesToHex(digest)
}

export async function validatePublicDevice(device, { allowRevoked = false } = {}) {
  if (!device?.id || !device?.user_id || (!allowRevoked && device.revoked_at)) {
    throw new E2EEError('invalid_device', 'TeaTime received an inactive encryption device.')
  }
  const calculated = await fingerprintPublicKeys(
    device.encryption_public_key,
    device.signing_public_key,
  )
  if (calculated !== device.key_fingerprint) {
    throw new E2EEError('fingerprint_mismatch', 'A device public-key fingerprint did not match its key material.')
  }
  return {
    ...device,
    encryption_public_key: normalizedPublicJWK(device.encryption_public_key),
    signing_public_key: normalizedPublicJWK(device.signing_public_key),
  }
}

export async function importEncryptionPublicKey(jwk) {
  return cryptoAPI().subtle.importKey(
    'jwk',
    normalizedPublicJWK(jwk),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
}

export async function importSigningPublicKey(jwk) {
  return cryptoAPI().subtle.importKey(
    'jwk',
    normalizedPublicJWK(jwk),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  )
}

export async function deriveWrappingKey(privateKey, publicKeyJWK, saltText, infoText) {
  const crypto = cryptoAPI()
  const publicKey = await importEncryptionPublicKey(publicKeyJWK)
  const sharedSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256,
  )
  const sourceKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey'])
  const salt = await crypto.subtle.digest('SHA-256', textEncoder.encode(saltText))
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: textEncoder.encode(infoText) },
    sourceKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export function contentAAD(envelope) {
  return textEncoder.encode([
    'teatime-content-v1',
    envelope.conversation_id,
    envelope.client_message_id,
    envelope.sender_device_id,
  ].join('|'))
}

export function wrappingAAD(envelope, recipientDeviceId) {
  return textEncoder.encode([
    'teatime-wrap-v1',
    envelope.conversation_id,
    envelope.client_message_id,
    recipientDeviceId,
  ].join('|'))
}

export function signingPayload(envelope) {
  const { signature: _signature, ...unsigned } = envelope
  return textEncoder.encode(stableStringify(unsigned))
}

export function decodeEnvelope(bodyText) {
  if (typeof bodyText !== 'string' || !bodyText.startsWith(PROTOCOL_PREFIX)) return null
  const bytes = base64UrlToBytes(bodyText.slice(PROTOCOL_PREFIX.length))
  if (bytes.byteLength > MAX_ENVELOPE_BYTES) {
    throw new E2EEError('invalid_envelope', 'Encrypted payload exceeds the protocol limit.')
  }

  let envelope
  try {
    envelope = JSON.parse(textDecoder.decode(bytes))
  } catch (error) {
    throw new E2EEError('invalid_envelope', 'Encrypted payload is not valid JSON.', error)
  }

  if (
    envelope?.v !== PROTOCOL_VERSION
    || envelope?.alg !== PROTOCOL_ALGORITHM
    || !envelope.conversation_id
    || !envelope.client_message_id
    || !envelope.sender_user_id
    || !envelope.sender_device_id
    || !envelope.sender_key_fingerprint
    || !envelope.ephemeral_public_key
    || !envelope.content_iv
    || !envelope.ciphertext
    || !Array.isArray(envelope.recipients)
    || !envelope.signature
  ) {
    throw new E2EEError('invalid_envelope', 'Encrypted payload is missing required fields.')
  }
  return envelope
}
