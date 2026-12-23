import './config/env.js'
import express from 'express'
import { pool, query } from './config/db.js'
import storage, { PROVIDER } from './services/storage.js'
import videos from './routes/videos.js'
import admin from './routes/admin.js'

const PORT = Number(process.env.PORT) || 8787
const ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean)

const app = express()
app.disable('x-powered-by')
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY)

app.use(async (req, res, next) => {
  try {
    if (await storage.handle(req, res)) return
  } catch (error) {
    return next(error)
  }
  next()
})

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
    if (!/^hls\/[\w.-]+(\/[\w.-]+)+$/.test(key) || key.includes('..')) return res.status(404).end()
    try {
      const file = await storage.open(key, req.headers.range)
      if (!file) return res.status(404).end()
      for (const [header, value] of Object.entries(file.headers)) if (value != null) res.set(header, String(value))
      res.status(file.status)
      if (req.method === 'HEAD' || !file.body) {
        file.body?.destroy?.()
        return res.end()
      }
      file.body.on('error', () => res.destroy())
      res.on('close', () => file.body.destroy?.())
      file.body.pipe(res)
    } catch (error) {
      next(error)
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
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  const status = error.status >= 400 && error.status < 500 ? error.status : 500
  if (status === 500) console.error(`${req.method} ${req.originalUrl}:`, error)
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
  (error) =>
    !error &&
    console.log(
      `Last Frame API on http://localhost:${PORT}  (storage: ${PROVIDER}; allowed sites: ${ORIGINS.join(', ')})`,
    ),
)
server.on('error', (error) => {
  console.error(
    error.code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use. Stop the other program or set PORT in be/.env.`
      : error,
  )
  process.exit(1)
})

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => pool.end().finally(() => process.exit(0)))
    setTimeout(() => process.exit(1), 10000).unref()
  })
}
