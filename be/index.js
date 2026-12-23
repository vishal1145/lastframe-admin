// The Last Frame API server. Start: npm start (or npm run dev to restart on every save).
import './config/env.js'
import express from 'express'
import { pool, query } from './config/db.js'
import storage, { PROVIDER } from './services/storage.js'
import videos from './routes/videos.js'
import admin from './routes/admin.js'

const PORT = Number(process.env.PORT) || 8787
// The sites allowed to call this API from a browser, comma-separated. Anything else gets no CORS headers.
const ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean)

const app = express()
app.disable('x-powered-by')
// behind a proxy (nginx, Cloudflare) the visitor's real address is in a header; set TRUST_PROXY=1 there
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY)

// STORAGE_PROVIDER=local only: this server also hands out the files and takes the uploads (S3 / R2 do that themselves)
app.use(async (req, res, next) => {
  try {
    if (await storage.handle(req, res)) return
  } catch (err) {
    return next(err)
  }
  next()
})

// MEDIA_PROXY=1 (development only): this server hands out the hls/ files from the private bucket itself, at /media/...
// It stands in for the CDN until one is connected. Set S3_PUBLIC_URL to this server's address + /media to use it.
// Not for the live site: every viewer's video would travel through this one server.
if (process.env.MEDIA_PROXY === '1' && PROVIDER !== 'local') {
  app.use('/media', async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range' })
    let key
    try {
      key = decodeURIComponent(req.path.slice(1))
    } catch {
      return res.status(400).end()
    }
    // only the finished stream files; the originals stay unreachable
    if (!/^hls\/[\w.-]+(\/[\w.-]+)+$/.test(key) || key.includes('..')) return res.status(404).end()
    try {
      const f = await storage.open(key, req.headers.range)
      if (!f) return res.status(404).end()
      for (const [k, v] of Object.entries(f.headers)) if (v != null) res.set(k, String(v))
      res.status(f.status)
      if (req.method === 'HEAD' || !f.body) {
        f.body?.destroy?.()
        return res.end()
      }
      f.body.on('error', () => res.destroy())
      res.on('close', () => f.body.destroy?.())
      f.body.pipe(res)
    } catch (err) {
      next(err)
    }
  })
}

app.use((req, res, next) => {
  const origin = req.headers.origin
  res.vary('Origin')
  if (origin && ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin)
    if (req.method === 'OPTIONS') {
      res.set({
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
      })
      return res.status(204).end()
    }
  }
  next()
})
// the admin API has its own, larger body limit, so it is mounted before the general one
app.use('/api/admin', admin)
app.use(express.json({ limit: '100kb' }))

app.get('/health', async (req, res) => {
  try {
    await query('select 1')
    res.json({ ok: true, storage: PROVIDER })
  } catch {
    res.status(503).json({ ok: false, error: 'database_unreachable' })
  }
})

app.use('/api/videos', videos)

app.use((req, res) => res.status(404).json({ error: 'not_found', message: 'No such address.' }))
// the visitor never sees the inside of an error; the full text goes to the server log
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  const status = err.status >= 400 && err.status < 500 ? err.status : 500
  if (status === 500) console.error(`${req.method} ${req.originalUrl}:`, err)
  res
    .status(status)
    .json(
      status === 500
        ? { error: 'server_error', message: 'Something went wrong.' }
        : { error: 'bad_request', message: 'The request could not be read.' },
    )
})

const server = app.listen(
  PORT,
  (err) =>
    !err &&
    console.log(
      `Last Frame API on http://localhost:${PORT}  (storage: ${PROVIDER}; allowed sites: ${ORIGINS.join(', ')})`,
    ),
)
server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Stop the other program or set PORT in be/.env.` : err,
  )
  process.exit(1)
})

// finish the requests in hand, then stop
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => pool.end().finally(() => process.exit(0)))
    setTimeout(() => process.exit(1), 10000).unref()
  })
}
