// The upload of a film's original file (HLD part A, ingestion). The file never passes through this server: the browser
// sends it straight to the storage, using short-lived addresses that only work for that one file.
import path from 'node:path'
import storage, { contentTypeFor } from './storage.js'
import * as videos from './videos.js'

const MB = 1024 * 1024

// read a number from the environment, falling back when it is unset or not a number, and clamp it to a safe range
const envNumber = (name, fallback, min, max) => Math.min(Math.max(Number(process.env[name]) || fallback, min), max)

export const MAX_BYTES = envNumber('UPLOAD_MAX_GB', 20, 0.001, 1000) * 1024 * MB // the largest file we accept
export const SINGLE_MAX = envNumber('UPLOAD_SINGLE_MAX_MB', 64, 5, 5000) * MB // up to this size the file goes in one request
export const PART_SIZE = envNumber('UPLOAD_PART_MB', 16, 5, 5000) * MB // above it, in parts of this size (storage minimum 5 MB)
export const MAX_PARTS = 10000 // the storage allows at most this many parts
export const MAX_PART_URLS_PER_REQUEST = 100
export const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.mkv', '.webm']
const URL_LIFETIME_SECONDS = 3600

export const extensionOf = (name) => path.extname(name).toLowerCase()
export const isVideoFile = (name) => VIDEO_EXTENSIONS.includes(extensionOf(name))
export const partCount = (video) => Math.ceil(video.upload_size / video.upload_part_size)

// Throws away an unfinished upload's pieces. A failure here must not block the admin: the storage cleans up by itself later.
export async function dropUnfinished(video) {
  if (!video.upload_key) return
  try {
    if (video.upload_id) await storage.cancelUpload(video.upload_key, video.upload_id)
    else if (video.upload_key !== video.source_key) await storage.remove(video.upload_key)
  } catch (err) {
    console.error(`uploads: could not clear the unfinished upload of video ${video.id}:`, err.message)
  }
}

// Hands out where the browser sends the file: one PUT for a small file, a multipart upload for a big one.
export async function begin(video, name, size) {
  await dropUnfinished(video) // an earlier try that was never finished
  // a new name each time, so a failed replacement can never damage the original that is already stored
  const key = `originals/${video.id}/source-${Date.now().toString(36)}${extensionOf(name)}`
  const contentType = contentTypeFor(key)

  let upload
  let uploadId = null
  let partSize = null
  if (size <= SINGLE_MAX) {
    const put = await storage.uploadUrl(key, { contentType, expiresIn: URL_LIFETIME_SECONDS })
    upload = { mode: 'single', ...put }
  } else {
    partSize = Math.max(PART_SIZE, Math.ceil(size / MAX_PARTS / MB) * MB) // grow the part size if 10,000 parts would not cover the file
    uploadId = await storage.startUpload(key, { contentType })
    upload = { mode: 'parts', partSize, partCount: Math.ceil(size / partSize) }
  }

  const updated = await videos.startUpload(video.id, { key, uploadId, name, size, partSize })
  return { upload, video: updated }
}

// One short-lived upload address per requested part (the Set drops duplicates).
export async function partUrls(video, partNumbers) {
  const urls = {}
  for (const n of new Set(partNumbers)) {
    urls[n] = (await storage.partUrl(video.upload_key, video.upload_id, n, { expiresIn: URL_LIFETIME_SECONDS })).url
  }
  return urls
}

// True when the receipts (partNumber, etag) cover every part exactly once.
export function receiptsComplete(parts, count) {
  return (
    Array.isArray(parts) &&
    parts.length === count &&
    new Set(parts.map((p) => p?.partNumber)).size === count &&
    parts.every(
      (p) =>
        Number.isInteger(p.partNumber) &&
        p.partNumber >= 1 &&
        p.partNumber <= count &&
        typeof p.etag === 'string' &&
        /^"?[\w-]{8,80}"?$/.test(p.etag),
    )
  )
}

export const joinParts = (video, parts) => storage.finishUpload(video.upload_key, video.upload_id, parts)

// Never trust "it is uploaded": asks the storage what is really there. Answers 'ok', 'missing' or 'wrong_size'.
export async function checkArrived(video) {
  const stat = await storage.stat(video.upload_key)
  if (!stat) return 'missing'
  if (stat.size !== video.upload_size) {
    await storage.remove(video.upload_key).catch(() => {})
    return 'wrong_size'
  }
  return 'ok'
}

// Removes the original this upload replaced, if any.
export async function removeReplacedOriginal(video) {
  if (!video.source_key || video.source_key === video.upload_key) return
  await storage
    .remove(video.source_key)
    .catch((err) => console.error(`uploads: could not remove the replaced original ${video.source_key}:`, err.message))
}

// Everything the storage holds for a film: the originals and the stream.
export async function removeAllFiles(videoId) {
  await storage.removePrefix(`originals/${videoId}/`)
  await storage.removePrefix(`hls/${videoId}/`)
}
