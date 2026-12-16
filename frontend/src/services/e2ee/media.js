import {
  E2EEError,
  base64UrlToBytes,
  bytesToBase64Url,
  cryptoAPI,
  randomUUID,
  stableStringify,
  textEncoder,
} from './primitives'

function mediaAAD(descriptor) {
  return textEncoder.encode(stableStringify({
    v: descriptor.v,
    filename: descriptor.filename,
    mime_type: descriptor.mime_type,
    size_bytes: descriptor.size_bytes,
  }))
}

export async function encryptAttachmentFile(file) {
  if (!(file instanceof Blob)) {
    throw new E2EEError('invalid_attachment', 'Encrypted media must be a File or Blob.')
  }

  const crypto = cryptoAPI()
  const keyBytes = crypto.getRandomValues(new Uint8Array(32))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const descriptor = {
    v: 1,
    filename: file.name || 'attachment',
    mime_type: file.type || 'application/octet-stream',
    size_bytes: file.size,
    key: bytesToBase64Url(keyBytes),
    iv: bytesToBase64Url(iv),
  }
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt'])
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: mediaAAD(descriptor),
      tagLength: 128,
    },
    key,
    await file.arrayBuffer(),
  )

  const encryptedFile = new File(
    [ciphertext],
    `tt-${randomUUID()}.ttenc`,
    // Ciphertext is opaque: the real MIME type lives only in the encrypted descriptor.
    { type: 'application/octet-stream', lastModified: Date.now() },
  )
  return { file: encryptedFile, descriptor }
}

export async function decryptAttachmentBlob(blob, descriptor) {
  if (!descriptor || descriptor.v !== 1 || !descriptor.key || !descriptor.iv) {
    throw new E2EEError('invalid_attachment', 'Encrypted attachment metadata is invalid.')
  }
  const key = await cryptoAPI().subtle.importKey(
    'raw',
    base64UrlToBytes(descriptor.key),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  )

  let plaintext
  try {
    plaintext = await cryptoAPI().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64UrlToBytes(descriptor.iv),
        additionalData: mediaAAD(descriptor),
        tagLength: 128,
      },
      key,
      await blob.arrayBuffer(),
    )
  } catch (error) {
    throw new E2EEError('attachment_decrypt_failed', 'Encrypted attachment authentication failed.', error)
  }

  if (plaintext.byteLength !== descriptor.size_bytes) {
    throw new E2EEError('attachment_size_mismatch', 'Encrypted attachment size check failed.')
  }
  return new Blob([plaintext], { type: descriptor.mime_type || 'application/octet-stream' })
}
