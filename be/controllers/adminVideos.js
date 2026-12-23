// The admin's films: request in, validation, answer out. SQL lives in services/videos.js and the upload flow in
// services/uploads.js, so this file only decides what is allowed and what the client gets back.
import storage from '../services/storage.js'
import * as videos from '../services/videos.js'
import * as uploads from '../services/uploads.js'
import { text, slugify } from '../utils/text.js'
import { fail } from '../utils/http.js'

const GB = 1024 * 1024 * 1024
const MAX_SLUG_TRIES = 50
const MAX_SORT_ORDER = 1e6

// [ request key, db column, max length, required? ]
const EDITABLE = [
  ['title', 'title', 200, true],
  ['description', 'description', 5000, false],
  ['category', 'category', 100, false],
  ['kind', 'kind', 100, false],
]

// the shape of a film as the admin page sees it (database columns -> friendly fields)
export const adminView = (v) => ({
  id: v.id,
  slug: v.slug,
  title: v.title,
  description: v.description,
  category: v.category,
  kind: v.kind,
  status: v.status,
  error: v.error,
  progress: v.progress,
  canStream: !!v.hls_key,
  published: !!v.published_at,
  sortOrder: v.sort_order,
  durationSeconds: v.duration_seconds,
  width: v.width,
  height: v.height,
  source: v.source_key ? { name: v.source_name, size: v.source_size } : null,
  uploading: v.upload_key ? { name: v.upload_name, size: v.upload_size } : null,
  poster: v.poster_key ? storage.publicUrl(v.poster_key) : null,
  createdAt: v.created_at,
  updatedAt: v.updated_at,
})

// Loads the film named in the address, or answers 404 and returns null.
async function load(req, res) {
  const video = await videos.findById(req.params.id)
  if (!video) fail(res, 404, 'not_found', 'No such video.')
  return video
}

const busy = (res, message) => fail(res, 409, 'busy', message)

// ---------------------------------------------------------------- list and details

export async function list(req, res) {
  const search = text(req.query.q, 100) // optional ?q=... filters by title
  const rows = await videos.listAll(search)
  res.json({ videos: rows.map(adminView) })
}

export async function create(req, res) {
  const body = req.body || {}
  const title = text(body.title, 200)
  if (!title) return fail(res, 400, 'bad_title', 'Give the film a title (up to 200 characters).')

  const fields = {
    description: text(body.description ?? '', 5000),
    category: text(body.category ?? '', 100),
    kind: text(body.kind ?? '', 100),
  }
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) return fail(res, 400, `bad_${name}`, `The ${name} is too long or not text.`)
  }

  const base = slugify(typeof body.slug === 'string' && body.slug.trim() ? body.slug : title) || 'film'
  // "barbarik" taken -> "barbarik-2", "barbarik-3", …
  for (let n = 1; n <= MAX_SLUG_TRIES; n++) {
    const slug = n === 1 ? base : `${base}-${n}`
    const video = await videos.createDraft({ slug, title, ...fields })
    if (video) return res.status(201).json({ video: adminView(video) })
  }
  fail(res, 409, 'slug_taken', 'Too many films share this name. Give it a different slug.')
}

export async function update(req, res) {
  const video = await load(req, res)
  if (!video) return
  const body = req.body || {}

  // collect "column = $n" fragments and their values as each field that was sent is validated
  const set = []
  const args = []
  const put = (column, value) => {
    args.push(value)
    set.push(`${column} = $${args.length}`)
  }

  for (const [key, column, max, required] of EDITABLE) {
    if (body[key] === undefined) continue
    const value = text(body[key], max)
    if (value === null || (required && !value)) {
      return fail(res, 400, `bad_${key}`, `The ${key} is empty, too long or not text.`)
    }
    put(column, value)
  }

  if (body.sortOrder !== undefined) {
    if (!Number.isInteger(body.sortOrder) || Math.abs(body.sortOrder) > MAX_SORT_ORDER) {
      return fail(res, 400, 'bad_sort_order', 'sortOrder must be a whole number.')
    }
    put('sort_order', body.sortOrder)
  }

  if (body.published !== undefined) {
    if (typeof body.published !== 'boolean') return fail(res, 400, 'bad_published', 'published must be true or false.')
    // publishing a film that is not ready is allowed: it shows on the site by itself once it is ready
    set.push(body.published ? 'published_at = coalesce(published_at, now())' : 'published_at = null')
  }

  if (!set.length) return fail(res, 400, 'nothing_to_change', 'Nothing to change.')
  res.json({ video: adminView(await videos.update(video.id, set, args)) })
}

export async function remove(req, res) {
  const video = await load(req, res)
  if (!video) return
  if (video.status === 'processing') return busy(res, 'This film is being processed. Try again when it has finished.')
  await uploads.dropUnfinished(video)
  // files first: if the storage fails, the film stays in the list and the delete can be tried again
  await uploads.removeAllFiles(video.id)
  await videos.remove(video.id)
  res.json({ deleted: video.id })
}

// ---------------------------------------------------------------- upload

export async function beginUpload(req, res) {
  const video = await load(req, res)
  if (!video) return
  if (video.status === 'processing')
    return busy(res, 'This film is being processed. Upload a new file when it has finished.')

  // check the file name and size the browser announced before any upload address is handed out
  const name = text(req.body?.filename, 255)
  const size = req.body?.size
  if (!name || !uploads.isVideoFile(name)) {
    return fail(res, 400, 'bad_file_type', `Choose a video file (${uploads.VIDEO_EXTENSIONS.join(', ')}).`)
  }
  if (!Number.isSafeInteger(size) || size < 1) return fail(res, 400, 'bad_size', 'The file is empty.')
  if (size > uploads.MAX_BYTES) {
    return fail(res, 413, 'too_big', `The file is larger than ${Math.round(uploads.MAX_BYTES / GB)} GB.`)
  }

  const { upload, video: updated } = await uploads.begin(video, name, size)
  res.json({ upload, video: adminView(updated) })
}

export async function uploadPartUrls(req, res) {
  const video = await load(req, res)
  if (!video) return
  if (!video.upload_id) return fail(res, 409, 'no_upload', 'No upload in parts is under way for this film.')

  const count = uploads.partCount(video)
  const wanted = req.body?.partNumbers
  const valid =
    Array.isArray(wanted) &&
    wanted.length >= 1 &&
    wanted.length <= uploads.MAX_PART_URLS_PER_REQUEST &&
    wanted.every((n) => Number.isInteger(n) && n >= 1 && n <= count)
  if (!valid) {
    const limit = uploads.MAX_PART_URLS_PER_REQUEST
    return fail(res, 400, 'bad_parts', `partNumbers must be up to ${limit} whole numbers from 1 to ${count}.`)
  }

  res.json({ urls: await uploads.partUrls(video, wanted) })
}

export async function completeUpload(req, res) {
  const video = await load(req, res)
  if (!video) return
  if (!video.upload_key) return fail(res, 409, 'no_upload', 'No upload is under way for this film.')

  // a multipart upload has to be joined first, from the receipt (partNumber, etag) of every part
  if (video.upload_id) {
    const count = uploads.partCount(video)
    const parts = req.body?.parts
    if (!uploads.receiptsComplete(parts, count)) {
      return fail(res, 400, 'bad_parts', `Send the receipt (partNumber, etag) of all ${count} parts.`)
    }
    try {
      await uploads.joinParts(video, parts)
    } catch (err) {
      console.error(`admin: storage refused to join the parts of video ${video.id}:`, err.message)
      return fail(res, 409, 'upload_incomplete', 'The storage could not join the parts. Upload the file again.')
    }
  }

  const arrived = await uploads.checkArrived(video)
  if (arrived !== 'ok') {
    const reset = await videos.clearUpload(video)
    return res.status(409).json({
      error: 'upload_incomplete',
      message:
        arrived === 'wrong_size'
          ? 'The file that arrived is not the size that was announced. Upload it again.'
          : 'The file did not arrive. Upload it again.',
      video: adminView(reset),
    })
  }

  // the file is really there: it becomes this film's source, and the worker picks the film up
  const updated = await videos.finishUpload(video.id)
  await uploads.removeReplacedOriginal(video)
  res.json({ video: adminView(updated) })
}

export async function cancelUpload(req, res) {
  const video = await load(req, res)
  if (!video) return
  if (!video.upload_key) return res.json({ video: adminView(video) })
  await uploads.dropUnfinished(video)
  res.json({ video: adminView(await videos.clearUpload(video)) })
}

// Sends the stored original through the worker again. The film leaves the site while it is processed, so this is for
// a film that failed or whose pieces came out wrong.
export async function reprocess(req, res) {
  const video = await load(req, res)
  if (!video) return
  if (!video.source_key) return fail(res, 409, 'no_original', 'Upload the film file first.')
  if (video.status === 'processing' || video.status === 'uploading') {
    return busy(res, 'This film is busy. Try again when it has finished.')
  }
  res.json({ video: adminView(await videos.queueForProcessing(video.id)) })
}
