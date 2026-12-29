// The processing worker (HLD part A, "transcode"). Start it next to the server: npm run worker
//
// It takes one 'uploaded' film at a time and:
//   1. downloads the original from the storage
//   2. cuts it into HLS: several qualities, each in 4-second pieces, plus a master playlist that lists the qualities
//   3. makes a poster picture, a short silent preview clip and a few stills along the film
//   4. uploads all of it to hls/<film id>/<version>/ and marks the film 'ready'
// If anything breaks, the film becomes 'failed' with the reason, and the admin page can start it again.
//
// Several workers may run at once (also on different computers): each film is claimed by exactly one of them.
import './config/env.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pool, query } from './config/db.js'
import storage, { contentTypeFor } from './services/storage.js'

const env = process.env
const WORK_DIR = path.resolve(env.WORK_DIR || path.join(os.tmpdir(), 'lastframe-work'))
const POLL_MS = (Number(env.WORKER_POLL_SECONDS) || 5) * 1000
const PRESET = env.FFMPEG_PRESET || 'fast' // x264 speed: ultrafast … veryfast, faster, fast, medium, slow (slower = smaller files)
const SEGMENT = 4 // seconds per piece
const FRAMES = 6 // stills along the film, for the site's film strips
const MAX_ATTEMPTS = 3
const STALE_MINUTES = 5 // a 'processing' film whose worker has been silent this long is taken over
const FFMPEG = env.FFMPEG_PATH || 'ffmpeg'
const FFPROBE = env.FFPROBE_PATH || 'ffprobe'

// The qualities, by the picture's short side (so 1080 means 1920x1080 for a wide film and 1080x1920 for an upright one).
// maxrate caps the video bitrate (kbit/s) so a phone on a weak connection can still pick the small ones.
const LADDER = [
  { side: 1080, maxrate: 5000, audio: 128 },
  { side: 720, maxrate: 2800, audio: 128 },
  { side: 480, maxrate: 1400, audio: 96 },
  { side: 360, maxrate: 800, audio: 64 },
]

const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a) // this computer's clock
const even = (n) => Math.max(2, Math.round(n / 2) * 2)
let stopping = false
let current = null // { id, child } while a film is being worked on

// ---------------------------------------------------------------- running ffmpeg / ffprobe
function run(cmd, args, { onLine } = {}) {
  return new Promise((ok, bad) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    if (current) current.child = child
    let out = '',
      err = '',
      rest = ''
    child.stdout.on('data', (d) => {
      if (!onLine) {
        out += d
        return
      }
      const lines = (rest + d).split('\n')
      rest = lines.pop()
      lines.forEach(onLine)
    })
    child.stderr.on('data', (d) => {
      err = (err + d).slice(-4000)
    })
    child.on('error', (e) =>
      bad(new Error(e.code === 'ENOENT' ? `${cmd} is not installed (sudo apt install ffmpeg)` : e.message)),
    )
    child.on('close', (code, signal) => {
      if (current) current.child = null
      if (code === 0) return ok(out)
      const e = new Error(
        signal
          ? `${cmd} was stopped`
          : `${cmd} failed: ${err.trim().split('\n').slice(-3).join(' | ') || `exit ${code}`}`,
      )
      e.stopped = !!signal
      bad(e)
    })
  })
}

async function probe(file) {
  let j
  try {
    j = JSON.parse(await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]))
  } catch (e) {
    if (e.stopped || /not installed/.test(e.message)) throw e
    throw new Error(
      'This file cannot be read as a video. It may be damaged or cut short: export it again and upload it.',
      { cause: e },
    )
  }
  const v = j.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  if (!v) throw new Error('This file has no video in it.')
  // phones store upright video as a sideways picture plus a "rotate" note; ffmpeg turns it while encoding
  const rot =
    Math.abs(Number(v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0)) % 180
  const [w, h] = rot === 90 ? [v.height, v.width] : [v.width, v.height]
  const duration = Number(j.format.duration) || Number(v.duration) || 0
  if (!(duration > 0) || !(w > 0) || !(h > 0)) throw new Error('Could not read the length or size of this video.')
  return {
    width: w,
    height: h,
    duration,
    hasAudio: j.streams.some((s) => s.codec_type === 'audio'),
    profile: v.profile,
    level: v.level,
  }
}

// ---------------------------------------------------------------- the steps
// The qualities this film gets: every ladder step that is not larger than the film itself, plus the film's own size on top
// when it falls between two steps (a 1600x900 film gets 900, 720, 480, 360). Never enlarged.
function rungs(src) {
  const short = Math.min(src.width, src.height)
  const sides = LADDER.filter((r) => r.side <= short)
  if (!sides.length || (short > sides[0].side * 1.15 && short < LADDER[0].side)) {
    // larger than the top step (4K) is brought down to it
    const above = [...LADDER].reverse().find((r) => r.side >= short) || LADDER[0]
    sides.unshift({
      ...above,
      side: short,
      maxrate: Math.round(above.maxrate * Math.min(1, (short / above.side) ** 1.5)),
    })
  }
  return sides.map((r) => {
    const k = r.side / short
    return {
      ...r,
      name: `${r.side}p`,
      width: k === 1 ? even(src.width) : even(src.width * k),
      height: k === 1 ? even(src.height) : even(src.height * k),
    }
  })
}

async function encodeRung(srcFile, src, r, dir, onProgress) {
  await fs.promises.mkdir(dir, { recursive: true })
  const args = [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-i',
    srcFile,
    '-map',
    '0:v:0',
    ...(src.hasAudio ? ['-map', '0:a:0'] : []),
    '-vf',
    `scale=${r.width}:${r.height}:flags=lanczos,setsar=1`,
    '-c:v',
    'libx264',
    '-preset',
    PRESET,
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '21',
    '-maxrate',
    `${r.maxrate}k`,
    '-bufsize',
    `${r.maxrate * 2}k`,
    // a keyframe exactly every SEGMENT seconds in every quality, so the player can switch quality at any piece
    '-force_key_frames',
    `expr:gte(t,n_forced*${SEGMENT})`,
    '-sc_threshold',
    '0',
    ...(src.hasAudio ? ['-c:a', 'aac', '-b:a', `${r.audio}k`, '-ac', '2', '-ar', '48000'] : []),
    '-f',
    'hls',
    '-hls_time',
    String(SEGMENT),
    '-hls_playlist_type',
    'vod',
    '-hls_flags',
    'independent_segments',
    '-hls_segment_type',
    'fmp4',
    '-hls_fmp4_init_filename',
    'init.mp4',
    '-hls_segment_filename',
    path.join(dir, 's%05d.m4s'),
    '-progress',
    'pipe:1',
    path.join(dir, 'index.m3u8'),
  ]
  await run(FFMPEG, args, {
    onLine: (l) => {
      const m = /^out_time_us=(\d+)/.exec(l)
      if (m) onProgress(Math.min(1, Number(m[1]) / 1e6 / src.duration))
    },
  })

  // what really came out: the codec name and the bitrate the master playlist must announce
  const p = JSON.parse(
    await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', path.join(dir, 'index.m3u8')]),
  )
  const v = p.streams.find((s) => s.codec_type === 'video')
  const profile = { High: '6400', Main: '4D40', 'Constrained Baseline': '42E0', Baseline: '4200' }[v.profile] || '6400'
  const codecs = [
    `avc1.${profile}${Number(v.level).toString(16).padStart(2, '0').toUpperCase()}`,
    ...(src.hasAudio ? ['mp4a.40.2'] : []),
  ].join(',')
  const playlist = await fs.promises.readFile(path.join(dir, 'index.m3u8'), 'utf8')
  const lines = playlist.split('\n')
  let peak = 0
  let bytes = 0
  let seconds = 0
  for (let i = 0; i < lines.length; i++) {
    const m = /^#EXTINF:([\d.]+)/.exec(lines[i])
    if (!m) continue
    const size = (await fs.promises.stat(path.join(dir, lines[i + 1].trim()))).size
    const d = Number(m[1])
    bytes += size
    seconds += d
    if (d >= 1) peak = Math.max(peak, (size * 8) / d) // bits-per-second of this piece; keep the highest
  }
  if (!seconds) throw new Error(`ffmpeg made no pieces for ${r.name}`)
  const avg = (bytes * 8) / seconds
  return {
    ...r,
    codecs,
    bandwidth: Math.ceil(Math.max(peak, avg)),
    average: Math.ceil(avg),
    frameRate: v.avg_frame_rate,
  }
}

function master(done) {
  // ffmpeg reports frame rate as a fraction like "30000/1001"; turn it into a plain number
  const fps = (f) => {
    const [a, b] = String(f).split('/').map(Number)
    return b ? (a / b).toFixed(3) : null
  }
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    ...done.flatMap((r) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},AVERAGE-BANDWIDTH=${r.average},RESOLUTION=${r.width}x${r.height},CODECS="${r.codecs}"${fps(r.frameRate) ? `,FRAME-RATE=${fps(r.frameRate)}` : ''}`,
      `${r.name}/index.m3u8`,
    ]),
    '',
  ].join('\n')
}

async function extras(srcFile, src, dir) {
  // an ffmpeg scale filter that shrinks the picture so its short side is at most `max` (never enlarged)
  const fit = (max) => {
    const k = Math.min(1, max / Math.min(src.width, src.height))
    return `scale=${even(src.width * k)}:${even(src.height * k)}:flags=lanczos,setsar=1`
  }
  // the poster: one frame from a little way in (the very first frame is often black)
  const at = Math.min(src.duration * 0.15, 8)
  await run(FFMPEG, [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-ss',
    at.toFixed(2),
    '-i',
    srcFile,
    '-frames:v',
    '1',
    '-vf',
    fit(720),
    '-q:v',
    '3',
    path.join(dir, 'poster.jpg'),
  ])
  // stills spread along the film, small, for the site's film strips (the /ads page runs them past the contact form)
  await fs.promises.mkdir(path.join(dir, 'frames'), { recursive: true })
  for (let i = 0; i < FRAMES; i++) {
    await run(FFMPEG, [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-ss',
      ((src.duration * (i + 0.5)) / FRAMES).toFixed(2),
      '-i',
      srcFile,
      '-frames:v',
      '1',
      '-vf',
      fit(360),
      '-q:v',
      '4',
      path.join(dir, 'frames', `${String(i + 1).padStart(2, '0')}.jpg`),
    ])
  }
  // the card's preview loop: silent, quick to start. A short film (an ad, ≤40 s) becomes its OWN whole self here, at a
  // higher resolution, so the site plays the full ad on the card without streaming — a plain muted loop autoplays in
  // every browser, while a streamed card does not (Chrome/Safari block it). A longer film gets up to 10 s from a little in.
  const shortFilm = src.duration <= 40
  const from = shortFilm ? 0 : src.duration > 20 ? Math.min(5, src.duration * 0.1) : 0
  const clipSecs = shortFilm ? Math.ceil(src.duration) : 10
  await run(FFMPEG, [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-ss',
    from.toFixed(2),
    '-i',
    srcFile,
    '-t',
    String(clipSecs),
    '-an',
    '-vf',
    fit(shortFilm ? 720 : 540),
    '-c:v',
    'libx264',
    '-preset',
    PRESET,
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '26',
    '-movflags',
    '+faststart',
    path.join(dir, 'clip.mp4'),
  ])
}

async function uploadDir(dir, prefix) {
  // collect every file under dir, recursing into sub-folders
  const files = []
  const walk = async (d) => {
    for (const e of await fs.promises.readdir(d, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(path.join(d, e.name))
      else files.push(path.join(d, e.name))
    }
  }
  await walk(dir)

  // the folder name changes on every re-processing, so these files never change and may be cached for a year
  const opts = (key) => ({ contentType: contentTypeFor(key), cacheControl: 'public, max-age=31536000, immutable' })

  // upload six files at a time; one that fails is retried up to 3 times with a growing wait
  let next = 0
  const one = async () => {
    while (next < files.length) {
      const f = files[next++]
      const key = `${prefix}/${path.relative(dir, f).split(path.sep).join('/')}`
      for (let tries = 1; ; tries++) {
        try {
          await storage.putFile(key, f, opts(key))
          break
        } catch (e) {
          if (tries >= 3 || stopping) throw e
          await new Promise((r) => setTimeout(r, 1500 * tries))
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, one))
  return files.length
}

// ---------------------------------------------------------------- one film, start to finish
async function process1(v) {
  const dir = path.join(WORK_DIR, `${v.id}-${process.pid}`)
  let pct = 0
  // every 5 s: mark "this worker is still alive" and save the progress %, so another worker knows not to take over
  const beat = setInterval(() => {
    query("update videos set processing_beat = now(), progress = $2 where id = $1 and status = 'processing'", [
      v.id,
      Math.round(pct),
    ]).catch(() => {})
  }, 5000)
  try {
    await fs.promises.rm(dir, { recursive: true, force: true })
    await fs.promises.mkdir(dir, { recursive: true })

    // room for the original plus what is made from it (the pieces together are usually smaller than the original)
    const need = (v.source_size || 0) * 3 + 200 * 1024 * 1024
    const fsStat = await fs.promises.statfs(dir)
    const free = fsStat.bavail * fsStat.bsize
    if (free < need)
      throw new Error(
        `Not enough free disk space to process this film: ${(need / 1e9).toFixed(1)} GB needed in ${WORK_DIR}, ${(free / 1e9).toFixed(1)} GB free.`,
      )

    const srcFile = path.join(dir, `source${path.extname(v.source_key)}`)
    log(`#${v.id} "${v.title}": downloading the original (${((v.source_size || 0) / 1e6).toFixed(0)} MB)`)
    await storage.downloadTo(v.source_key, srcFile)
    pct = 5
    const src = await probe(srcFile)
    const list = rungs(src)
    log(
      `#${v.id}: ${src.width}x${src.height}, ${src.duration.toFixed(1)} s${src.hasAudio ? '' : ', no sound'} -> ${list.map((r) => r.name).join(', ')}`,
    )

    const out = path.join(dir, 'out')
    // bigger pictures take longer: share the 5-90 % of the bar by pixel count
    const weight = list.map((r) => r.width * r.height)
    const total = weight.reduce((a, b) => a + b, 0)
    const done = []
    let before = 0
    for (const [i, r] of list.entries()) {
      const t = Date.now()
      done.push(
        await encodeRung(srcFile, src, r, path.join(out, r.name), (f) => {
          pct = 5 + 85 * ((before + f * weight[i]) / total)
        }),
      )
      before += weight[i]
      log(
        `#${v.id}: ${r.name} done in ${((Date.now() - t) / 1000).toFixed(0)} s (${(done.at(-1).average / 1000).toFixed(0)} kbit/s)`,
      )
    }
    await fs.promises.writeFile(path.join(out, 'master.m3u8'), master(done))
    await extras(srcFile, src, out)
    pct = 93
    await fs.promises.rm(srcFile, { force: true })

    const version = Date.now().toString(36)
    const prefix = `hls/${v.id}/${version}`
    const count = await uploadDir(out, prefix)
    pct = 99
    // only finish if this worker still holds the film (it could have been taken over after a long freeze)
    const r = await query(
      `update videos set status = 'ready', error = null, progress = null, processing_beat = null,
         hls_key = $2, poster_key = $3, clip_key = $4, duration_seconds = $5, width = $6, height = $7, frame_count = $9
       where id = $1 and status = 'processing' and source_key = $8 returning id`,
      [
        v.id,
        `${prefix}/master.m3u8`,
        `${prefix}/poster.jpg`,
        `${prefix}/clip.mp4`,
        Math.round(src.duration),
        src.width,
        src.height,
        v.source_key,
        FRAMES,
      ],
    )
    if (!r.rowCount) {
      await storage.removePrefix(`${prefix}/`).catch(() => {})
      throw Object.assign(new Error('the film changed while it was being processed'), { quiet: true })
    }
    log(`#${v.id}: ready, ${count} files in ${prefix}/`)
    // the pieces of an earlier processing of this film
    const old = v.hls_key && path.posix.dirname(v.hls_key)
    if (old && old !== prefix && old.startsWith(`hls/${v.id}/`))
      await storage
        .removePrefix(`${old}/`)
        .catch((e) => log(`#${v.id}: could not remove the old pieces in ${old}: ${e.message}`))
  } finally {
    clearInterval(beat)
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

// Takes the next film: one that is waiting, or one whose worker died (no "still alive" mark for STALE_MINUTES).
async function claim() {
  const { rows } = await query(
    `update videos set status = 'processing', progress = 0, processing_beat = now(), attempts = attempts + 1, error = null
     where id = (
       select id from videos
       where source_key is not null and (status = 'uploaded' or (status = 'processing' and processing_beat < now() - interval '${STALE_MINUTES} minutes'))
       order by updated_at for update skip locked limit 1)
     returning *`,
  )
  return rows[0]
}

async function loop() {
  log(`worker started (storage: ${storage.provider}, work folder: ${WORK_DIR}, x264 preset: ${PRESET})`)
  while (!stopping) {
    let v
    try {
      v = await claim()
    } catch (e) {
      log('cannot reach the database:', e.message)
    }
    if (!v) {
      await new Promise((r) => setTimeout(r, POLL_MS))
      continue
    }
    if (v.attempts > MAX_ATTEMPTS) {
      await query(
        `update videos set status = 'failed', progress = null, processing_beat = null, error = $2 where id = $1`,
        [v.id, `Processing was started ${MAX_ATTEMPTS} times and never finished.`],
      )
      continue
    }
    current = { id: v.id, child: null }
    try {
      await process1(v)
    } catch (e) {
      if (stopping) {
        // being shut down: hand the film back so the next worker start picks it up
        await query(
          `update videos set status = 'uploaded', progress = null, processing_beat = null, attempts = greatest(attempts - 1, 0) where id = $1 and status = 'processing'`,
          [v.id],
        ).catch(() => {})
        log(`#${v.id}: stopped, put back in the queue`)
      } else if (!e.quiet) {
        log(`#${v.id}: FAILED: ${e.message}`)
        await query(
          `update videos set status = 'failed', progress = null, processing_beat = null, error = $2 where id = $1 and status = 'processing'`,
          [v.id, String(e.message).slice(0, 1000)],
        ).catch(() => {})
      }
    }
    current = null
  }
  await pool.end()
  log('worker stopped')
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (stopping) process.exit(1)
    stopping = true
    log('stopping…')
    current?.child?.kill('SIGTERM')
  })
}

loop()
