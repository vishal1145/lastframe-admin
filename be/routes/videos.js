// The catalog API the site reads (LLD step 1: "page load -> metadata").
//   GET /api/videos        every film the site may show, in order
//   GET /api/videos/:id    one film, by its number or its slug
//   POST /api/videos/:id/playback   where its stream is (LLD step 2: "press play")
// The two GETs answer with details and pictures only and may be cached. The address of the stream is given out
// separately, by POST /playback, at the moment the viewer presses play.
import { Router } from 'express'
import { query } from '../config/db.js'
import storage from '../services/storage.js'

const router = Router()

const url = (key) => (key ? storage.publicUrl(key) : null)
const clock = (s) => (s == null ? null : `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`)

const card = (v) => ({
  id: v.id,
  slug: v.slug,
  title: v.title,
  category: v.category,
  kind: v.kind,
  durationSeconds: v.duration_seconds,
  duration: clock(v.duration_seconds),
  width: v.width,
  height: v.height,
  poster: url(v.poster_key),
  clip: url(v.clip_key),
  canStream: !!v.hls_key,
})
const full = (v) => ({ ...card(v), description: v.description, publishedAt: v.published_at })

// only what the public may see: ready and published
const VISIBLE = `status = 'ready' and published_at is not null and published_at <= now()`

router.get('/', async (req, res) => {
  const { rows } = await query(`select * from videos where ${VISIBLE} order by sort_order, id`)
  res.set('Cache-Control', 'public, max-age=60')
  res.json({ videos: rows.map(card) })
})

router.get('/:id', async (req, res) => {
  const id = req.params.id
  const byNumber = /^[1-9]\d{0,14}$/.test(id)
  if (!byNumber && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) return res.status(404).json({ error: 'not_found', message: 'No such video.' })
  const { rows } = await query(`select * from videos where ${VISIBLE} and ${byNumber ? 'id' : 'slug'} = $1`, [byNumber ? Number(id) : id])
  if (!rows[0]) return res.status(404).json({ error: 'not_found', message: 'No such video.' })
  res.set('Cache-Control', 'public, max-age=60')
  res.json({ video: full(rows[0]) })
})

// LLD step 2: the viewer pressed play. Answers with where the stream is; the player then loads the master playlist,
// picks a quality and fetches the pieces straight from the CDN, never through this server.
// It is a POST on purpose: it is an action ("start playing"), it must not be cached, and it is the one place where a
// later rule (sign-in, country, a paid film) can say no before any video is handed out.
router.post('/:id/playback', async (req, res) => {
  const id = req.params.id
  const byNumber = /^[1-9]\d{0,14}$/.test(id)
  if (!byNumber && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) return res.status(404).json({ error: 'not_found', message: 'No such video.' })
  const { rows } = await query(`select * from videos where ${VISIBLE} and ${byNumber ? 'id' : 'slug'} = $1`, [byNumber ? Number(id) : id])
  const v = rows[0]
  if (!v) return res.status(404).json({ error: 'not_found', message: 'No such video.' })
  if (!v.hls_key) return res.status(409).json({ error: 'not_playable', message: 'This film is not ready to play yet.' })
  res.set('Cache-Control', 'no-store')
  res.json({
    playback: {
      videoId: v.id,
      type: 'hls',
      manifestUrl: storage.publicUrl(v.hls_key),
      mimeType: 'application/vnd.apple.mpegurl',
      poster: url(v.poster_key),
      durationSeconds: v.duration_seconds,
      width: v.width,
      height: v.height,
    },
  })
})

export default router
