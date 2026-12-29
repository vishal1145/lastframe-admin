// The storage adaptor. Every other file talks to video storage through this one and never to S3 / R2 directly,
// so the store can be switched by changing STORAGE_PROVIDER in server/.env (s3 | r2 | local) and restarting.
//
// Rules for callers:
//  - A `key` is the path inside the store, e.g. 'originals/42/source.mp4' or 'hls/42/master.m3u8'. Save keys in the
//    database, never full addresses: publicUrl(key) builds the address for whichever store is active.
//  - Switching the provider does not move files that are already stored. Copy them once, then switch.
import '../config/env.js'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

const env = process.env
export const PROVIDER = (env.STORAGE_PROVIDER || 'local').trim().toLowerCase()

const need = (name) => {
  const v = (env[name] || '').trim()
  if (!v) throw new Error(`storage: ${name} is empty in server/.env (needed for STORAGE_PROVIDER=${PROVIDER})`)
  return v
}
const noSlash = (s) => (s || '').trim().replace(/\/+$/, '')

// keys come from our own code, but a bad one must never reach outside the store
const clean = (key) => {
  const k = String(key || '').replace(/^\/+/, '')
  if (!k || k.includes('\\') || k.split('/').some((p) => p === '' || p === '.' || p === '..'))
    throw new Error(`storage: bad key "${key}"`)
  return k
}
// a folder to delete: at least two levels deep ("hls/42/"), so one wrong call can never empty "hls/" or the whole store
const folder = (prefix) => {
  const k = clean(String(prefix || '').replace(/\/+$/, ''))
  if (!k.includes('/')) throw new Error(`storage: removePrefix needs a folder such as "hls/42/", not "${prefix}"`)
  return k + '/'
}
const urlPath = (key) => clean(key).split('/').map(encodeURIComponent).join('/')

const TYPES = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.vtt': 'text/vtt',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
}
export const contentTypeFor = (key) => TYPES[path.extname(String(key)).toLowerCase()] || 'application/octet-stream'

// ---------------------------------------------------------------- S3 and R2 (one code path: R2 speaks the S3 protocol)
async function cloud(cfg) {
  const s3 = await import('@aws-sdk/client-s3')
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner')
  const { Upload } = await import('@aws-sdk/lib-storage')
  const { NodeHttpHandler } = await import('@smithy/node-http-handler')
  const { Agent } = await import('node:https')
  const client = new s3.S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint || undefined,
    forcePathStyle: !!cfg.pathStyle,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    // The media proxy (index.js, MEDIA_PROXY=1) opens one store connection per viewer per piece of film. Room for many at
    // once, and a request that gets no data for 30 s fails instead of hanging for ever (the default pool of 50 with no
    // timeout froze every stream once a few viewers watched together, 2026-12-28).
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 5000,
      requestTimeout: 30000,
      httpsAgent: new Agent({ keepAlive: true, maxSockets: 256 }),
    }),
    // Only add checksums where the store demands them. The SDK's newer default adds them to every upload, which R2 can
    // reject and which puts extra fields into the browser upload addresses.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })
  const Bucket = cfg.bucket
  const base = cfg.publicUrl || cfg.fallbackUrl
  const missing = (e) => e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404

  const list = async (prefix = '') => {
    const out = []
    let token
    do {
      const r = await client.send(new s3.ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }))
      for (const o of r.Contents || []) out.push({ key: o.Key, size: o.Size })
      token = r.IsTruncated ? r.NextContinuationToken : undefined
    } while (token)
    return out
  }

  return {
    // body: Buffer, string or a readable stream. Large bodies are sent in parts automatically.
    async put(key, body, { contentType, cacheControl } = {}) {
      const Key = clean(key)
      await new Upload({
        client,
        params: {
          Bucket,
          Key,
          Body: body,
          ContentType: contentType || contentTypeFor(Key),
          CacheControl: cacheControl,
        },
      }).done()
      return Key
    },
    async downloadTo(key, file) {
      const r = await client.send(new s3.GetObjectCommand({ Bucket, Key: clean(key) }))
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await pipeline(r.Body, fs.createWriteStream(file))
      return file
    },
    async exists(key) {
      try {
        await client.send(new s3.HeadObjectCommand({ Bucket, Key: clean(key) }))
        return true
      } catch (e) {
        if (missing(e)) return false
        throw e
      }
    },
    // Opens a stored file for reading: { status, body (a stream), headers } or null when it is not there.
    // range is the browser's Range header, passed through, so seeking in a video works.
    async open(key, range) {
      try {
        const r = await client.send(new s3.GetObjectCommand({ Bucket, Key: clean(key), Range: range || undefined }))
        return {
          status: r.ContentRange ? 206 : 200,
          body: r.Body,
          headers: {
            'Content-Type': r.ContentType,
            'Content-Length': r.ContentLength,
            'Content-Range': r.ContentRange,
            'Cache-Control': r.CacheControl,
            ETag: r.ETag,
            'Accept-Ranges': 'bytes',
          },
        }
      } catch (e) {
        if (missing(e)) return null
        if (e?.name === 'InvalidRange') return { status: 416, body: null, headers: {} }
        throw e
      }
    },
    // { size } of a stored file, or null when it is not there
    async stat(key) {
      try {
        const r = await client.send(new s3.HeadObjectCommand({ Bucket, Key: clean(key) }))
        return { size: r.ContentLength }
      } catch (e) {
        if (missing(e)) return null
        throw e
      }
    },
    list,
    async remove(key) {
      await client.send(new s3.DeleteObjectCommand({ Bucket, Key: clean(key) }))
    },
    async removePrefix(prefix) {
      const keys = (await list(folder(prefix))).map((o) => o.key)
      for (let i = 0; i < keys.length; i += 1000) {
        const r = await client.send(
          new s3.DeleteObjectsCommand({
            Bucket,
            Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
          }),
        )
        if (r.Errors?.length)
          throw new Error(
            `storage: could not delete ${r.Errors.length} file(s), first: ${r.Errors[0].Key} (${r.Errors[0].Code})`,
          )
      }
      return keys.length
    },

    // The address the browser sends the file to (one request, files up to 5 GB). The browser must send the same Content-Type.
    async uploadUrl(key, { contentType, expiresIn = 900 } = {}) {
      const Key = clean(key)
      const type = contentType || contentTypeFor(Key)
      const url = await getSignedUrl(client, new s3.PutObjectCommand({ Bucket, Key, ContentType: type }), { expiresIn })
      return { method: 'PUT', url, headers: { 'Content-Type': type } }
    },
    // Large files, in parts: every part except the last must be at least 5 MB, and there can be at most 10,000 parts.
    async startUpload(key, { contentType } = {}) {
      const Key = clean(key)
      const r = await client.send(
        new s3.CreateMultipartUploadCommand({ Bucket, Key, ContentType: contentType || contentTypeFor(Key) }),
      )
      return r.UploadId
    },
    async partUrl(key, uploadId, partNumber, { expiresIn = 3600 } = {}) {
      const url = await getSignedUrl(
        client,
        new s3.UploadPartCommand({ Bucket, Key: clean(key), UploadId: uploadId, PartNumber: partNumber }),
        { expiresIn },
      )
      return { method: 'PUT', url, headers: {} }
    },
    // parts: [{ partNumber, etag }] - the etag is the ETag header each part upload answered with
    async finishUpload(key, uploadId, parts) {
      const Parts = [...parts]
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }))
      await client.send(
        new s3.CompleteMultipartUploadCommand({
          Bucket,
          Key: clean(key),
          UploadId: uploadId,
          MultipartUpload: { Parts },
        }),
      )
    },
    async cancelUpload(key, uploadId) {
      await client.send(new s3.AbortMultipartUploadCommand({ Bucket, Key: clean(key), UploadId: uploadId }))
    },

    // The address viewers load a file from (CDN). Use this for HLS: the playlists point at their segments by relative path.
    publicUrl(key) {
      return `${base}/${urlPath(key)}`
    },
    // A private, expiring address for ONE file (e.g. downloading an original). Not for HLS playlists: the segments
    // they list would not carry the signature.
    async signedUrl(key, { expiresIn = 900 } = {}) {
      return getSignedUrl(client, new s3.GetObjectCommand({ Bucket, Key: clean(key) }), { expiresIn })
    },
    // mounted by the server; only the local store answers requests itself
    async handle() {
      return false
    },
  }
}

// ---------------------------------------------------------------- this computer (no account needed)
function local(cfg) {
  const root = path.resolve(cfg.dir)
  const tmp = path.join(root, '.uploads')
  const file = (key) => path.join(root, ...clean(key).split('/'))
  const sign = (...bits) => crypto.createHmac('sha256', cfg.secret).update(bits.join('\n')).digest('hex')
  const signed = (kind, what, expiresIn) => {
    const exp = Math.floor(Date.now() / 1000) + expiresIn
    return `exp=${exp}&sig=${sign(kind, what, exp)}`
  }
  const valid = (kind, what, q) => {
    const exp = +q.get('exp'),
      sig = q.get('sig') || ''
    const want = sign(kind, what, exp)
    return (
      exp > Date.now() / 1000 &&
      sig.length === want.length &&
      crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))
    )
  }
  const write = async (to, body) => {
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    const part = `${to}.${crypto.randomBytes(4).toString('hex')}.part` // never leave a half-written file under the real name
    try {
      await pipeline(
        typeof body === 'string' || Buffer.isBuffer(body) ? Readable.from([body]) : body,
        fs.createWriteStream(part),
      )
      await fs.promises.rename(part, to)
    } catch (e) {
      await fs.promises.rm(part, { force: true })
      throw e
    }
  }
  const walk = async (dir, out = []) => {
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (p !== tmp) await walk(p, out)
      } else if (!e.name.endsWith('.part')) out.push(p)
    }
    return out
  }
  const list = async (prefix = '') => {
    const out = []
    for (const p of await walk(root)) {
      const key = path.relative(root, p).split(path.sep).join('/')
      if (key.startsWith(prefix)) out.push({ key, size: (await fs.promises.stat(p)).size })
    }
    return out.sort((a, b) => (a.key < b.key ? -1 : 1))
  }
  const cors = (res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range')
    res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Length, Content-Range')
  }
  const end = (res, code, text = '') => {
    res.statusCode = code
    res.end(text)
  }
  const send = async (req, res, key) => {
    const p = file(key)
    const st = await fs.promises.stat(p).catch(() => null)
    if (!st?.isFile()) return end(res, 404, 'not found')
    res.setHeader('Content-Type', contentTypeFor(key))
    res.setHeader('Accept-Ranges', 'bytes')
    let start = 0,
      stop = st.size - 1
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = +m[1]
        if (m[2]) stop = Math.min(+m[2], stop)
      } else start = Math.max(0, st.size - +m[2])
      if (start > stop) {
        res.setHeader('Content-Range', `bytes */${st.size}`)
        return end(res, 416)
      }
      res.statusCode = 206
      res.setHeader('Content-Range', `bytes ${start}-${stop}/${st.size}`)
    }
    res.setHeader('Content-Length', st.size ? stop - start + 1 : 0)
    if (req.method === 'HEAD' || !st.size) return res.end()
    await pipeline(fs.createReadStream(p, { start, end: stop }), res).catch(() => {}) // the viewer closing the tab is not an error
  }

  return {
    async put(key, body) {
      await write(file(key), body)
      return clean(key)
    },
    async downloadTo(key, to) {
      await fs.promises.mkdir(path.dirname(to), { recursive: true })
      await fs.promises.copyFile(file(key), to)
      return to
    },
    async exists(key) {
      return !!(await fs.promises.stat(file(key)).catch(() => null))?.isFile()
    },
    async stat(key) {
      const st = await fs.promises.stat(file(key)).catch(() => null)
      return st?.isFile() ? { size: st.size } : null
    },
    list,
    async remove(key) {
      await fs.promises.rm(file(key), { force: true })
    },
    async removePrefix(prefix) {
      const dir = folder(prefix)
      const found = await list(dir)
      for (const o of found) await fs.promises.rm(file(o.key), { force: true })
      // the folders the files were in, deepest first; rmdir only removes a folder that is empty
      const dirs = new Set()
      for (const o of found)
        for (let d = path.posix.dirname(o.key); d.length >= dir.length - 1; d = path.posix.dirname(d)) dirs.add(d)
      for (const d of [...dirs].sort((x, y) => y.length - x.length)) await fs.promises.rmdir(file(d)).catch(() => {})
      return found.length
    },

    async uploadUrl(key, { contentType, expiresIn = 900 } = {}) {
      const k = clean(key)
      return {
        method: 'PUT',
        url: `${cfg.url}/_storage/put/${urlPath(k)}?${signed('put', k, expiresIn)}`,
        headers: { 'Content-Type': contentType || contentTypeFor(k) },
      }
    },
    async startUpload(key) {
      clean(key)
      const id = crypto.randomBytes(12).toString('hex')
      await fs.promises.mkdir(path.join(tmp, id), { recursive: true })
      return id
    },
    async partUrl(key, uploadId, partNumber, { expiresIn = 3600 } = {}) {
      if (!/^[a-f0-9]{24}$/.test(uploadId) || !(partNumber >= 1 && partNumber <= 10000))
        throw new Error('storage: bad upload id or part number')
      return {
        method: 'PUT',
        url: `${cfg.url}/_storage/part/${uploadId}/${partNumber}?${signed('part', `${uploadId}/${partNumber}`, expiresIn)}`,
        headers: {},
      }
    },
    async finishUpload(key, uploadId, parts) {
      if (!/^[a-f0-9]{24}$/.test(uploadId)) throw new Error('storage: bad upload id')
      const dir = path.join(tmp, uploadId),
        to = file(key)
      await fs.promises.mkdir(path.dirname(to), { recursive: true })
      const part = `${to}.${uploadId}.part`
      try {
        const out = fs.createWriteStream(part)
        for (const p of [...parts].sort((a, b) => a.partNumber - b.partNumber))
          await pipeline(fs.createReadStream(path.join(dir, String(p.partNumber))), out, { end: false })
        await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())))
        await fs.promises.rename(part, to)
      } catch (e) {
        await fs.promises.rm(part, { force: true })
        throw e
      }
      await fs.promises.rm(dir, { recursive: true, force: true })
    },
    async cancelUpload(key, uploadId) {
      if (/^[a-f0-9]{24}$/.test(uploadId))
        await fs.promises.rm(path.join(tmp, uploadId), { recursive: true, force: true })
    },

    publicUrl(key) {
      return `${cfg.url}/media/${urlPath(key)}`
    },
    async signedUrl(key, { expiresIn = 900 } = {}) {
      const k = clean(key)
      return `${cfg.url}/_storage/get/${urlPath(k)}?${signed('get', k, expiresIn)}`
    },

    // Mount on the server before its own routes: `if (await storage.handle(req, res)) return`. Answers the addresses above.
    async handle(req, res) {
      const u = new URL(req.url, 'http://x')
      const m = /^\/(media|_storage\/put|_storage\/get|_storage\/part)\/(.+)$/.exec(u.pathname)
      if (!m) return false
      cors(res)
      if (req.method === 'OPTIONS') {
        end(res, 204)
        return true
      }
      try {
        const rest = decodeURIComponent(m[2])
        if (m[1] === 'media') {
          if (req.method !== 'GET' && req.method !== 'HEAD') end(res, 405)
          else await send(req, res, clean(rest))
        } else if (m[1] === '_storage/get') {
          if (!valid('get', clean(rest), u.searchParams)) end(res, 403, 'link expired or not valid')
          else await send(req, res, rest)
        } else if (m[1] === '_storage/put') {
          if (req.method !== 'PUT') end(res, 405)
          else if (!valid('put', clean(rest), u.searchParams)) end(res, 403, 'link expired or not valid')
          else {
            await write(file(rest), req)
            end(res, 200)
          }
        } else {
          const [id, n] = rest.split('/')
          if (req.method !== 'PUT') end(res, 405)
          else if (
            !/^[a-f0-9]{24}$/.test(id) ||
            !/^\d{1,5}$/.test(n || '') ||
            !valid('part', `${id}/${n}`, u.searchParams)
          )
            end(res, 403, 'link expired or not valid')
          else if (!fs.existsSync(path.join(tmp, id))) end(res, 404, 'no such upload')
          else {
            const p = path.join(tmp, id, n)
            await write(p, req)
            const hash = crypto.createHash('md5')
            await pipeline(fs.createReadStream(p), hash)
            res.setHeader('ETag', `"${hash.digest('hex')}"`)
            end(res, 200)
          }
        }
      } catch {
        if (!res.headersSent) end(res, 400, 'bad request')
        else res.destroy()
      }
      return true
    },
  }
}

// ---------------------------------------------------------------- pick the store named in .env
async function make() {
  if (PROVIDER === 's3') {
    const region = need('S3_REGION'),
      bucket = need('S3_BUCKET')
    return cloud({
      region,
      bucket,
      accessKeyId: need('S3_ACCESS_KEY_ID'),
      secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
      endpoint: noSlash(env.S3_ENDPOINT),
      pathStyle: env.S3_FORCE_PATH_STYLE === '1', // both only for S3-compatible test servers
      publicUrl: noSlash(env.S3_PUBLIC_URL),
      fallbackUrl: `https://${bucket}.s3.${region}.amazonaws.com`,
    })
  }
  if (PROVIDER === 'r2') {
    const account = need('R2_ACCOUNT_ID')
    return cloud({
      region: 'auto',
      bucket: need('R2_BUCKET'),
      accessKeyId: need('R2_ACCESS_KEY_ID'),
      secretAccessKey: need('R2_SECRET_ACCESS_KEY'),
      endpoint: `https://${account}.r2.cloudflarestorage.com`,
      publicUrl: need('R2_PUBLIC_URL').replace(/\/+$/, ''), // R2 buckets have no public address of their own
    })
  }
  if (PROVIDER === 'local') {
    const here = path.dirname(fileURLToPath(import.meta.url))
    return local({
      dir: path.resolve(here, env.LOCAL_STORAGE_DIR || '../storage'),
      url: noSlash(env.LOCAL_SERVER_URL) || 'http://localhost:8787',
      secret: env.LOCAL_STORAGE_SECRET || crypto.randomBytes(24).toString('hex'), // no secret set: links stop working when the server restarts
    })
  }
  throw new Error(`storage: STORAGE_PROVIDER="${PROVIDER}" is not known. Use s3, r2 or local.`)
}

const store = await make()

export const storage = {
  provider: PROVIDER,
  ...store,
  // upload a file from this computer's disk (the worker's FFmpeg output)
  putFile(key, file, opts) {
    return store.put(key, fs.createReadStream(file), opts)
  },
}
export default storage
