// The admin API: sign in, keep the list of films, and upload a film's original file (HLD part A, ingestion).
//
//   POST   /api/admin/login                         { email, password } -> { token }
//   GET    /api/admin/videos                        every film, whatever its status
//   POST   /api/admin/videos                        { title, category?, kind?, description? } -> a new 'draft' film
//   PATCH  /api/admin/videos/:id                    change details, order, or published
//   DELETE /api/admin/videos/:id                    the film and all its files
//   POST   /api/admin/videos/:id/upload             { filename, size } -> where the browser sends the file
//   POST   /api/admin/videos/:id/upload/parts       { partNumbers } -> addresses for those parts (big files only)
//   POST   /api/admin/videos/:id/upload/complete    { parts? } -> checks the file arrived; film becomes 'uploaded'
//   POST   /api/admin/videos/:id/upload/cancel
//   POST   /api/admin/videos/:id/process            put the stored original through FFmpeg again (after a failure)
//
// The file itself never passes through this server: the browser sends it straight to the storage, using short-lived
// addresses that only work for that one file.
import path from 'node:path'
import express, { Router } from 'express'
import { query } from '../config/db.js'
import storage, { contentTypeFor } from '../services/storage.js'
import { login, requireAdmin } from '../middleware/auth.js'

// ---------------------------------------------------------------- limits (all adjustable in .env)
const MB = 1024 * 1024

// read a number from the environment, falling back when it is unset or not a number, and clamp it to a safe range
const num = (name, fallback, min, max) => Math.min(Math.max(Number(process.env[name]) || fallback, min), max)

const MAX_BYTES = num('UPLOAD_MAX_GB', 20, 0.001, 1000) * 1024 * MB // the largest file we accept
const SINGLE_MAX = num('UPLOAD_SINGLE_MAX_MB', 64, 5, 5000) * MB    // up to this size the file goes in one request
const PART_SIZE = num('UPLOAD_PART_MB', 16, 5, 5000) * MB           // above it, in parts of this size (storage minimum is 5 MB)
const MAX_PARTS = 10000                                             // the storage allows at most this many parts
const VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.mkv', '.webm']

const router = Router()
router.use(express.json({ limit: '2mb' })) // a 20 GB upload reports up to 10,000 part receipts when it completes

router.post('/login', login)
router.use(requireAdmin) // every route below this line needs a valid admin token

// ---------------------------------------------------------------- small helpers
const fail = (res, status, error, message) => res.status(status).json({ error, message })

// a trimmed string no longer than max, or null when the value is missing, too long, or not text
const text = (v, max) => (typeof v === 'string' && v.trim().length <= max ? v.trim() : null)

// turn a title into a URL-safe slug: "The Broken Wheel!" -> "the-broken-wheel"
const slugify = (s) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // drop the accent marks that NFKD split off
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')     // every run of other characters becomes one dash
    .replace(/^-+|-+$/g, '')         // no leading or trailing dash
    .slice(0, 60)                    // keep it short
    .replace(/-+$/, '')              // the slice above may have left a trailing dash

// the shape of a film as the admin page sees it (database columns -> friendly fields)
const view = (v) => ({
  id: v.id, slug: v.slug, title: v.title, description: v.description, category: v.category, kind: v.kind,
  status: v.status, error: v.error, progress: v.progress, canStream: !!v.hls_key, published: !!v.published_at, sortOrder: v.sort_order,
  durationSeconds: v.duration_seconds, width: v.width, height: v.height,
  source: v.source_key ? { name: v.source_name, size: v.source_size } : null,
  uploading: v.upload_key ? { name: v.upload_name, size: v.upload_size } : null,
  poster: v.poster_key ? storage.publicUrl(v.poster_key) : null,
  createdAt: v.created_at, updatedAt: v.updated_at,
})

// loads the film named in the address, or answers 404 and returns null
async function film(req, res) {
  if (!/^[1-9]\d{0,14}$/.test(req.params.id)) {
    fail(res, 404, 'not_found', 'No such video.')
    return null
  }
  const { rows } = await query('select * from videos where id = $1', [Number(req.params.id)])
  if (!rows[0]) fail(res, 404, 'not_found', 'No such video.')
  return rows[0] || null
}

// throws away an unfinished upload's pieces; a failure here must not block the admin (the storage cleans up by itself later)
async function dropUpload(v) {
  if (!v.upload_key) return
  try {
    if (v.upload_id) await storage.cancelUpload(v.upload_key, v.upload_id)
    else if (v.upload_key !== v.source_key) await storage.remove(v.upload_key)
  } catch (err) {
    console.error(`admin: could not clear the unfinished upload of video ${v.id}:`, err.message)
  }
}

// the SQL that empties every "upload in progress" column at once; reused by complete / cancel
const CLEAR_UPLOAD = 'upload_key = null, upload_id = null, upload_name = null, upload_size = null, upload_part_size = null'

// ---------------------------------------------------------------- list and details
router.get('/videos', async (req, res) => {
  // optional ?q=... filters by title; LIKE wildcards in the term are escaped so they match literally
  const q = text(req.query.q, 100)
  const { rows } = q
    ? await query(
        `select * from videos where title ilike $1 escape '\\' order by sort_order, id`,
        [`%${q.replace(/[\\%_]/g, '\\$&')}%`],
      )
    : await query('select * from videos order by sort_order, id')
  res.json({ videos: rows.map(view) })
})

router.post('/videos', async (req, res) => {
  const b = req.body || {}
  const title = text(b.title, 200)
  if (!title) return fail(res, 400, 'bad_title', 'Give the film a title (up to 200 characters).')

  const fields = {
    description: text(b.description ?? '', 5000),
    category: text(b.category ?? '', 100),
    kind: text(b.kind ?? '', 100),
  }
  for (const [k, v] of Object.entries(fields)) {
    if (v === null) return fail(res, 400, `bad_${k}`, `The ${k} is too long or not text.`)
  }

  const base = slugify(typeof b.slug === 'string' && b.slug.trim() ? b.slug : title) || 'film'
  // "barbarik" taken -> "barbarik-2", "barbarik-3", …
  for (let n = 1; n <= 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`
    const { rows } = await query(
      `insert into videos (slug, title, description, category, kind, sort_order)
       values ($1, $2, $3, $4, $5, (select coalesce(max(sort_order), 0) + 10 from videos)) on conflict (slug) do nothing returning *`,
      [slug, title, fields.description, fields.category, fields.kind],
    )
    if (rows[0]) return res.status(201).json({ video: view(rows[0]) })
  }
  fail(res, 409, 'slug_taken', 'Too many films share this name. Give it a different slug.')
})

router.patch('/videos/:id', async (req, res) => {
  const v = await film(req, res)
  if (!v) return
  const b = req.body || {}

  // collect "column = $n" fragments and their values as we validate each field that was sent
  const set = []
  const args = []
  const put = (col, val) => {
    args.push(val)
    set.push(`${col} = $${args.length}`)
  }

  // [ request key, db column, max length, required? ]
  const editable = [
    ['title', 'title', 200, true],
    ['description', 'description', 5000, false],
    ['category', 'category', 100, false],
    ['kind', 'kind', 100, false],
  ]
  for (const [key, col, max, required] of editable) {
    if (b[key] === undefined) continue
    const val = text(b[key], max)
    if (val === null || (required && !val)) return fail(res, 400, `bad_${key}`, `The ${key} is empty, too long or not text.`)
    put(col, val)
  }

  if (b.sortOrder !== undefined) {
    if (!Number.isInteger(b.sortOrder) || Math.abs(b.sortOrder) > 1e6) return fail(res, 400, 'bad_sort_order', 'sortOrder must be a whole number.')
    put('sort_order', b.sortOrder)
  }

  if (b.published !== undefined) {
    if (typeof b.published !== 'boolean') return fail(res, 400, 'bad_published', 'published must be true or false.')
    // publishing a film that is not ready is allowed: it shows on the site by itself once it is ready
    set.push(b.published ? 'published_at = coalesce(published_at, now())' : 'published_at = null')
  }

  if (!set.length) return fail(res, 400, 'nothing_to_change', 'Nothing to change.')
  args.push(v.id)
  const { rows } = await query(`update videos set ${set.join(', ')} where id = $${args.length} returning *`, args)
  res.json({ video: view(rows[0]) })
})

router.delete('/videos/:id', async (req, res) => {
  const v = await film(req, res)
  if (!v) return
  if (v.status === 'processing') return fail(res, 409, 'busy', 'This film is being processed. Try again when it has finished.')
  await dropUpload(v)
  // files first: if the storage fails, the film stays in the list and the delete can be tried again
  await storage.removePrefix(`originals/${v.id}/`)
  await storage.removePrefix(`hls/${v.id}/`)
  await query('delete from videos where id = $1', [v.id])
  res.json({ deleted: v.id })
})

// ---------------------------------------------------------------- upload

router.post('/videos/:id/upload', async (req, res) => {
  const v = await film(req, res)
  if (!v) return
  if (v.status === 'processing') return fail(res, 409, 'busy', 'This film is being processed. Upload a new file when it has finished.')

  // check the file name and size the browser announced before we hand out any upload address
  const name = text(req.body?.filename, 255)
  const size = req.body?.size
  const ext = name ? path.extname(name).toLowerCase() : ''
  if (!name || !VIDEO_EXT.includes(ext)) return fail(res, 400, 'bad_file_type', `Choose a video file (${VIDEO_EXT.join(', ')}).`)
  if (!Number.isSafeInteger(size) || size < 1) return fail(res, 400, 'bad_size', 'The file is empty.')
  if (size > MAX_BYTES) return fail(res, 413, 'too_big', `The file is larger than ${Math.round(MAX_BYTES / 1024 / MB)} GB.`)

  await dropUpload(v) // an earlier try that was never finished
  // a new name each time, so a failed replacement can never damage the original that is already stored
  const key = `originals/${v.id}/source-${Date.now().toString(36)}${ext}`
  const contentType = contentTypeFor(key)

  // small file -> one PUT; big file -> a multipart upload split into equal parts
  let answer
  let uploadId = null
  let partSize = null
  if (size <= SINGLE_MAX) {
    const put = await storage.uploadUrl(key, { contentType, expiresIn: 3600 })
    answer = { mode: 'single', ...put }
  } else {
    partSize = Math.max(PART_SIZE, Math.ceil(size / MAX_PARTS / MB) * MB) // grow the part size if 10,000 parts would not cover the file
    uploadId = await storage.startUpload(key, { contentType })
    answer = { mode: 'parts', partSize, partCount: Math.ceil(size / partSize) }
  }

  const { rows } = await query(
    `update videos set status = 'uploading', error = null, upload_key = $2, upload_id = $3, upload_name = $4, upload_size = $5, upload_part_size = $6
     where id = $1 returning *`,
    [v.id, key, uploadId, name, size, partSize],
  )
  res.json({ upload: answer, video: view(rows[0]) })
})

router.post('/videos/:id/upload/parts', async (req, res) => {
  const v = await film(req, res)
  if (!v) return
  if (!v.upload_id) return fail(res, 409, 'no_upload', 'No upload in parts is under way for this film.')

  const count = Math.ceil(v.upload_size / v.upload_part_size)
  const wanted = req.body?.partNumbers
  const validRequest =
    Array.isArray(wanted) &&
    wanted.length >= 1 &&
    wanted.length <= 100 &&
    wanted.every((n) => Number.isInteger(n) && n >= 1 && n <= count)
  if (!validRequest) {
    return fail(res, 400, 'bad_parts', `partNumbers must be up to 100 whole numbers from 1 to ${count}.`)
  }

  // one short-lived upload address per requested part (Set drops duplicates)
  const urls = {}
  for (const n of new Set(wanted)) {
    urls[n] = (await storage.partUrl(v.upload_key, v.upload_id, n, { expiresIn: 3600 })).url
  }
  res.json({ urls })
})

router.post('/videos/:id/upload/complete', async (req, res) => {
  const v = await film(req, res)
  if (!v) return
  if (!v.upload_key) return fail(res, 409, 'no_upload', 'No upload is under way for this film.')

  // a multipart upload has to be joined first, from the receipt (partNumber, etag) of every part
  if (v.upload_id) {
    const count = Math.ceil(v.upload_size / v.upload_part_size)
    const parts = req.body?.parts
    const ok =
      Array.isArray(parts) &&
      parts.length === count &&
      new Set(parts.map((p) => p?.partNumber)).size === count && // every part present, none twice
      parts.every((p) =>
        Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= count &&
        typeof p.etag === 'string' && /^"?[\w-]{8,80}"?$/.test(p.etag),
      )
    if (!ok) return fail(res, 400, 'bad_parts', `Send the receipt (partNumber, etag) of all ${count} parts.`)
    try {
      await storage.finishUpload(v.upload_key, v.upload_id, parts)
    } catch (err) {
      console.error(`admin: storage refused to join the parts of video ${v.id}:`, err.message)
      return fail(res, 409, 'upload_incomplete', 'The storage could not join the parts. Upload the file again.')
    }
  }

  // never trust "it is uploaded": ask the storage what is really there
  const st = await storage.stat(v.upload_key)
  if (!st || st.size !== v.upload_size) {
    if (st) await storage.remove(v.upload_key).catch(() => {})
    const { rows } = await query(`update videos set status = $2, ${CLEAR_UPLOAD} where id = $1 returning *`, [v.id, v.source_key ? 'uploaded' : 'draft'])
    return res.status(409).json({
      error: 'upload_incomplete',
      message: st
        ? 'The file that arrived is not the size that was announced. Upload it again.'
        : 'The file did not arrive. Upload it again.',
      video: view(rows[0]),
    })
  }

  // the file is really there: make the just-uploaded file this film's source and clear the upload columns
  const { rows } = await query(
    `update videos set status = 'uploaded', error = null, attempts = 0, progress = null, source_key = upload_key, source_name = upload_name, source_size = upload_size, ${CLEAR_UPLOAD}
     where id = $1 returning *`,
    [v.id],
  )
  // remove the original this upload replaced, if any
  if (v.source_key && v.source_key !== v.upload_key) {
    await storage.remove(v.source_key).catch((err) => console.error(`admin: could not remove the replaced original ${v.source_key}:`, err.message))
  }
  res.json({ video: view(rows[0]) })
})

router.post('/videos/:id/upload/cancel', async (req, res) => {
  const v = await film(req, res)
  if (!v) return
  if (!v.upload_key) return res.json({ video: view(v) })
  await dropUpload(v)
  const { rows } = await query(`update videos set status = $2, ${CLEAR_UPLOAD} where id = $1 returning *`, [v.id, v.source_key ? 'uploaded' : 'draft'])
  res.json({ video: view(rows[0]) })
})

// Sends the stored original through the worker again. The film leaves the site while it is processed, so this is for a
// film that failed or whose pieces came out wrong.
router.post('/videos/:id/process', async (req, res) => {
  const v = await film(req, res)
  if (!v) return
  if (!v.source_key) return fail(res, 409, 'no_original', 'Upload the film file first.')
  if (v.status === 'processing' || v.status === 'uploading') return fail(res, 409, 'busy', 'This film is busy. Try again when it has finished.')
  const { rows } = await query(`update videos set status = 'uploaded', error = null, attempts = 0, progress = null where id = $1 returning *`, [v.id])
  res.json({ video: view(rows[0]) })
})

export default router
