import path from 'node:path'
import storage from '../services/storage.js'
import * as videos from '../services/videos.js'
import { clock, text } from '../utils/text.js'
import { fail } from '../utils/http.js'

const CATALOG_CACHE = 'public, max-age=60'

const url = (key) => (key ? storage.publicUrl(key) : null)
const notFound = (res) => fail(res, 404, 'not_found', 'No such video.')

export const card = (row) => ({
  id: row.id,
  slug: row.slug,
  title: row.title,
  category: row.category,
  kind: row.kind,
  durationSeconds: row.duration_seconds,
  duration: clock(row.duration_seconds),
  width: row.width,
  height: row.height,
  poster: url(row.poster_key),
  clip: url(row.clip_key),
  // stills along the film (worker.js), for the site's film strips; none for films processed before the worker made them
  frames: Array.from({ length: row.hls_key ? row.frame_count || 0 : 0 }, (_, i) =>
    url(`${path.posix.dirname(row.hls_key)}/frames/${String(i + 1).padStart(2, '0')}.jpg`),
  ),
  canStream: !!row.hls_key,
})

const details = (row) => ({ ...card(row), description: row.description, publishedAt: row.published_at })

// ?category=Ad keeps one category (the site's /ad-studio page asks for the ads this way)
export async function list(req, res) {
  const category = text(req.query.category ?? '', 100)
  if (category === null) return fail(res, 400, 'bad_category', 'The category is too long or not text.')
  const rows = await videos.listVisible(category)
  res.set('Cache-Control', CATALOG_CACHE)
  res.json({ videos: rows.map(card) })
}

export async function one(req, res) {
  const video = await videos.findVisible(req.params.id)
  if (!video) return notFound(res)
  res.set('Cache-Control', CATALOG_CACHE)
  res.json({ video: details(video) })
}

export async function playback(req, res) {
  const video = await videos.findVisible(req.params.id)
  if (!video) return notFound(res)
  if (!video.hls_key) return fail(res, 409, 'not_playable', 'This film is not ready to play yet.')
  res.set('Cache-Control', 'no-store')
  res.json({
    playback: {
      videoId: video.id,
      type: 'hls',
      manifestUrl: storage.publicUrl(video.hls_key),
      mimeType: 'application/vnd.apple.mpegurl',
      poster: url(video.poster_key),
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
    },
  })
}
