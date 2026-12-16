import api from './api'

/**
 * Upload service for handling file uploads to R2 via presigned URLs
 */

export class UploadService {
  /**
   * Initialize upload and get presigned URL
   */
  static async initUpload(conversationId, file) {
    // api.request attaches the bearer token and transparently refreshes it on 401.
    return api.request('/uploads/init', {
      method: 'POST',
      body: JSON.stringify({
        conversation_id: conversationId,
        filename: file.name,
        mime_type: file.type || 'application/octet-stream',
        size_bytes: file.size,
      }),
    })
  }

  /**
   * Upload file to R2 using presigned URL
   */
  static async uploadToR2(presignedUrl, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()

      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable && onProgress) {
          const percentComplete = (e.loaded / e.total) * 100
          onProgress(percentComplete)
        }
      })

      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve()
        } else {
          reject(new Error(`Upload failed with status ${xhr.status}`))
        }
      })

      xhr.addEventListener('error', () => {
        reject(new Error('Network error during upload'))
      })

      xhr.open('PUT', presignedUrl)
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
      xhr.send(file)
    })
  }

  /**
   * Mark upload as complete
   */
  static async completeUpload(attachmentId) {
    return api.request('/uploads/complete', {
      method: 'POST',
      body: JSON.stringify({ attachment_id: attachmentId }),
    })
  }

  /**
   * Get download URL for attachment
   */
  static async getAttachmentUrl(attachmentId) {
    return api.request(`/attachments/${attachmentId}/url`)
  }

  /**
   * Full upload flow: init -> upload -> complete
   */
  static async uploadFile(conversationId, file, onProgress) {
    // Step 1: Initialize upload
    const initData = await this.initUpload(conversationId, file)

    // Step 2: Upload to R2
    await this.uploadToR2(initData.presigned_url, file, onProgress)

    // Step 3: Mark complete
    console.log('Completing upload with attachment_id:', initData.attachment_id)
    await this.completeUpload(initData.attachment_id)

    return {
      attachmentId: initData.attachment_id,
      objectKey: initData.object_key,
    }
  }

  /**
   * Validate file before upload
   */
  static validateFile(file, maxSizeBytes = 50 * 1024 * 1024, { encrypted = false } = {}) {
    // 50MB default
    const allowedTypes = [
      'image/',
      'video/',
      'audio/',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument',
      'text/',
    ]

    if (file.size > maxSizeBytes) {
      return {
        valid: false,
        error: `File size exceeds ${Math.round(maxSizeBytes / 1024 / 1024)}MB limit`,
      }
    }

    // Encrypted uploads are opaque ciphertext, so the plaintext type does not matter.
    const isAllowed = encrypted || allowedTypes.some((type) => file.type.startsWith(type))
    if (!isAllowed) {
      return {
        valid: false,
        error: 'File type not allowed',
      }
    }

    return { valid: true }
  }
}
