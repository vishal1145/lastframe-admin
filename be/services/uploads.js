import path from 'node:path'
import storage, { contentTypeFor } from './storage.js'
import * as videos from './videos.js'

const MB = 1024 * 1024

const envNumber = (name, fallback, min, max) =>
  Math.min(Math.max(Number(process.env[name]) || fallback, min), max)

export const MAX_BYTES = envNumber('UPLOAD_MAX_GB', 20, 0.001, 1000) * 1024 * MB
export const SINGLE_MAX = envNumber('UPLOAD_SINGLE_MAX_MB', 64, 5, 5000) * MB
export const PART_SIZE = envNumber('UPLOAD_PART_MB', 16, 5, 5000) * MB
export const MAX_PARTS = 10000
export const MAX_PART_URLS_PER_REQUEST = 100
export const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.mkv', '.webm']
const URL_LIFETIME_SECONDS = 3600

export const extensionOf = (name) => path.extname(name).toLowerCase()
export const isVideoFile = (name) => VIDEO_EXTENSIONS.includes(extensionOf(name))
export const partCount = (video) => Math.ceil(video.upload_size / video.upload_part_size)

export async function dropUnfinished(video) {
  if (!video.upload_key) return
  try {
    if (video.upload_id) await storage.cancelUpload(video.upload_key, video.upload_id)
    else if (video.upload_key !== video.source_key) await storage.remove(video.upload_key)
  } catch (error) {
    console.error(`uploads: could not clear the unfinished upload of video ${video.id}:`, error.message)
  }
}

export async function begin(video, name, size) {
  await dropUnfinished(video)
  const freshKey = `originals/${video.id}/source-${Date.now().toString(36)}${extensionOf(name)}`
  const contentType = contentTypeFor(freshKey)

  let upload
  let uploadId = null
  let partSize = null
  if (size <= SINGLE_MAX) {
    const singleTarget = await storage.uploadUrl(freshKey, { contentType, expiresIn: URL_LIFETIME_SECONDS })
    upload = { mode: 'single', ...singleTarget }
  } else {
    partSize = Math.max(PART_SIZE, Math.ceil(size / MAX_PARTS / MB) * MB)
    uploadId = await storage.startUpload(freshKey, { contentType })
    upload = { mode: 'parts', partSize, partCount: Math.ceil(size / partSize) }
  }

  const updated = await videos.startUpload(video.id, { key: freshKey, uploadId, name, size, partSize })
  return { upload, video: updated }
}

export async function partUrls(video, partNumbers) {
  const uniqueParts = [...new Set(partNumbers)]
  const entries = await Promise.all(
    uniqueParts.map(async (part) => [
      part,
      (await storage.partUrl(video.upload_key, video.upload_id, part, { expiresIn: URL_LIFETIME_SECONDS })).url,
    ]),
  )
  return Object.fromEntries(entries)
}

export function receiptsComplete(parts, count) {
  return (
    Array.isArray(parts) &&
    parts.length === count &&
    new Set(parts.map((part) => part?.partNumber)).size === count &&
    parts.every(
      (part) =>
        Number.isInteger(part.partNumber) &&
        part.partNumber >= 1 &&
        part.partNumber <= count &&
        typeof part.etag === 'string' &&
        /^"?[\w-]{8,80}"?$/.test(part.etag),
    )
  )
}

export const joinParts = (video, parts) => storage.finishUpload(video.upload_key, video.upload_id, parts)

export async function checkArrived(video) {
  const stored = await storage.stat(video.upload_key)
  if (!stored) return 'missing'
  if (stored.size !== video.upload_size) {
    await storage.remove(video.upload_key).catch(() => {})
    return 'wrong_size'
  }
  return 'ok'
}

export async function removeReplacedOriginal(video) {
  if (!video.source_key || video.source_key === video.upload_key) return
  await storage
    .remove(video.source_key)
    .catch((error) =>
      console.error(`uploads: could not remove the replaced original ${video.source_key}:`, error.message),
    )
}

export async function removeAllFiles(videoId) {
  await storage.removePrefix(`originals/${videoId}/`)
  await storage.removePrefix(`hls/${videoId}/`)
}
