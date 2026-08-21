import {
  E2EEError,
  cryptoAPI,
  fingerprintPublicKeys,
  normalizedPublicJWK,
  randomUUID,
} from './primitives'

const DATABASE_NAME = 'teatime-e2ee'
const DATABASE_VERSION = 1
export const IDENTITY_STORE = 'identities'
export const TRUST_STORE = 'trusted-devices'

function openDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new E2EEError(
      'storage_unavailable',
      'Encrypted messaging requires IndexedDB to keep private keys on this device.',
    ))
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    request.addEventListener('upgradeneeded', () => {
      const database = request.result
      if (!database.objectStoreNames.contains(IDENTITY_STORE)) {
        database.createObjectStore(IDENTITY_STORE, { keyPath: 'userId' })
      }
      if (!database.objectStoreNames.contains(TRUST_STORE)) {
        database.createObjectStore(TRUST_STORE, { keyPath: 'key' })
      }
    })
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(new E2EEError(
      'storage_unavailable',
      'TeaTime could not open its encrypted device-key store.',
      request.error,
    )))
  })
}

export async function readStore(storeName, key) {
  const database = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly')
      const request = transaction.objectStore(storeName).get(key)
      request.addEventListener('success', () => resolve(request.result || null))
      request.addEventListener('error', () => reject(request.error))
    })
  } finally {
    database.close()
  }
}

export async function writeStore(storeName, value) {
  const database = await openDatabase()
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite')
      transaction.objectStore(storeName).put(value)
      transaction.addEventListener('complete', resolve)
      transaction.addEventListener('error', () => reject(transaction.error))
      transaction.addEventListener('abort', () => reject(transaction.error))
    })
  } finally {
    database.close()
  }
}

function defaultDeviceName() {
  const platform = globalThis.navigator?.userAgentData?.platform
    || globalThis.navigator?.platform
    || 'Browser'
  return `TeaTime Web · ${platform}`.slice(0, 100)
}

export async function generateIdentity(userId, deviceName = defaultDeviceName()) {
  const crypto = cryptoAPI()
  const encryptionKeys = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  )
  const signingKeys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const encryptionPublicKey = normalizedPublicJWK(
    await crypto.subtle.exportKey('jwk', encryptionKeys.publicKey),
  )
  const signingPublicKey = normalizedPublicJWK(
    await crypto.subtle.exportKey('jwk', signingKeys.publicKey),
  )

  return {
    userId,
    deviceId: randomUUID(),
    deviceName,
    encryptionPrivateKey: encryptionKeys.privateKey,
    signingPrivateKey: signingKeys.privateKey,
    encryptionPublicKey,
    signingPublicKey,
    keyFingerprint: await fingerprintPublicKeys(encryptionPublicKey, signingPublicKey),
    createdAt: new Date().toISOString(),
  }
}
