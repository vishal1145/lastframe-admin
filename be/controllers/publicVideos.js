// The catalog the site reads (LLD step 1: "page load -> metadata") and the stream address (step 2: "press play").
// The two GETs answer with details and pictures only and may be cached. The address of the stream is given out
// separately, by POST /playback, at the moment the viewer presses play.
import storage from '../services/storage.js'
import * as videos from '../services/videos.js'
import { clock } from '../utils/text.js'
import { fail } from '../utils/http.js'

const CATALOG_CACHE = 'public, max-age=60'

const url = (key) => (key ? storage.publicUrl(key) : null)
const notFound = (res) => fail(res, 404, 'not_found', 'No such video.')

// a film as the site's Work section shows it
export const card = (v) => ({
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

const details = (v) => ({ ...card(v), description: v.description, publishedAt: v.published_at })

export async function list(req, res) {
  const rows = await videos.listVisible()
  res.set('Cache-Control', CATALOG_CACHE)
  res.json({ videos: rows.map(card) })
}

export async function one(req, res) {
  const video = await videos.findVisible(req.params.id)
  if (!video) return notFound(res)
  res.set('Cache-Control', CATALOG_CACHE)
  res.json({ video: details(video) })
}

// The viewer pressed play. Answers with where the stream is; the player then loads the master playlist, picks a
// quality and fetches the pieces straight from the CDN, never through this server.
// It is a POST on purpose: it is an action ("start playing"), it must not be cached, and it is the one place where a
// later rule (sign-in, country, a paid film) can say no before any video is handed out.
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
