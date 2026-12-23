// Checks that the store named in server/.env really works: `npm run storage:check`.
// It writes a few small test files under _check/<random>/, reads them back every way the app will, then deletes them.
import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { storage } from '../services/storage.js'

const dir = `_check/${crypto.randomBytes(4).toString('hex')}/`
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-storage-'))
let failed = 0,
  server
const step = async (name, fn) => {
  try {
    const note = await fn()
    console.log(`  ok    ${name}${note ? `  (${note})` : ''}`)
  } catch (e) {
    failed++
    console.log(`  FAIL  ${name}\n        ${e.name || 'Error'}: ${e.message}`)
  }
}
const same = (a, b, what) => {
  if (!Buffer.from(a).equals(Buffer.from(b))) throw new Error(`${what}: what came back is not what was sent`)
}

console.log(`\nStorage check: STORAGE_PROVIDER=${storage.provider}\n`)

if (storage.provider === 'local') {
  // the local store's addresses are answered by the server, so run a tiny one for the check
  const port = +new URL(process.env.LOCAL_SERVER_URL || 'http://localhost:8787').port || 80
  server = http.createServer(async (req, res) => {
    if (!(await storage.handle(req, res))) {
      res.statusCode = 404
      res.end()
    }
  })
  await new Promise((ok, bad) => server.once('error', bad).listen(port, ok)).catch((e) => {
    console.log(`  FAIL  could not open port ${port}: ${e.message}`)
    process.exit(1)
  })
}

const text = `hello from the storage check ${new Date().toISOString()}`
await step('write a file', () => storage.put(`${dir}hello.txt`, text))
await step('the file is there', async () => {
  if (!(await storage.exists(`${dir}hello.txt`))) throw new Error('exists() says no')
})
await step('a missing file is reported missing', async () => {
  if (await storage.exists(`${dir}nope.txt`)) throw new Error('exists() says yes')
})
await step('read it back to disk', async () => {
  const f = await storage.downloadTo(`${dir}hello.txt`, path.join(tmp, 'hello.txt'))
  same(fs.readFileSync(f), text, 'download')
})
await step('upload a file from disk', async () => {
  const f = path.join(tmp, 'seg.ts')
  fs.writeFileSync(f, crypto.randomBytes(300 * 1024))
  await storage.putFile(`${dir}hls/720p/seg_001.ts`, f)
  const back = await storage.downloadTo(`${dir}hls/720p/seg_001.ts`, path.join(tmp, 'seg.back'))
  same(fs.readFileSync(back), fs.readFileSync(f), 'putFile')
})
await step('list a folder', async () => {
  const l = await storage.list(dir)
  if (l.length !== 2) throw new Error(`expected 2 files, got ${l.length}`)
  return l.map((o) => o.key.slice(dir.length)).join(', ')
})

await step('browser-style upload (one request)', async () => {
  const body = crypto.randomBytes(64 * 1024)
  const u = await storage.uploadUrl(`${dir}originals/small.mp4`, { contentType: 'video/mp4' })
  const r = await fetch(u.url, { method: u.method, headers: u.headers, body })
  if (!r.ok) throw new Error(`the upload address answered ${r.status}: ${(await r.text()).slice(0, 200)}`)
  const back = await storage.downloadTo(`${dir}originals/small.mp4`, path.join(tmp, 'small.back'))
  same(fs.readFileSync(back), body, 'upload')
})
await step('browser-style upload in parts (for big files)', async () => {
  const key = `${dir}originals/big.mp4`
  const chunks = [crypto.randomBytes(5 * 1024 * 1024), crypto.randomBytes(123456)] // every part but the last must be 5 MB or more
  const id = await storage.startUpload(key, { contentType: 'video/mp4' })
  try {
    const parts = []
    for (let i = 0; i < chunks.length; i++) {
      const u = await storage.partUrl(key, id, i + 1)
      const r = await fetch(u.url, { method: u.method, headers: u.headers, body: chunks[i] })
      if (!r.ok) throw new Error(`part ${i + 1} answered ${r.status}: ${(await r.text()).slice(0, 200)}`)
      const etag = r.headers.get('etag')
      if (!etag)
        throw new Error(
          `part ${i + 1}: no ETag header came back (in the browser this needs ETag in the bucket's CORS "expose headers")`,
        )
      parts.push({ partNumber: i + 1, etag })
    }
    await storage.finishUpload(key, id, parts)
  } catch (e) {
    await storage.cancelUpload(key, id).catch(() => {})
    throw e
  }
  const back = await storage.downloadTo(key, path.join(tmp, 'big.back'))
  same(fs.readFileSync(back), Buffer.concat(chunks), 'parts')
  return '5.1 MB in 2 parts'
})
await step('private link that expires', async () => {
  const r = await fetch(await storage.signedUrl(`${dir}hello.txt`, { expiresIn: 60 }))
  if (!r.ok) throw new Error(`the link answered ${r.status}`)
  same(Buffer.from(await r.arrayBuffer()), text, 'signed link')
})

// The viewers' address depends on the CDN / public-access setup, which is done in the dashboard, not here: report it, do not fail on it.
const pub = storage.publicUrl(`${dir}hello.txt`)
try {
  const r = await fetch(pub)
  console.log(
    r.ok
      ? `  ok    viewers' address works  (${pub})`
      : `  note  viewers' address answered ${r.status}: ${pub}\n        Uploads work, but viewers cannot load files yet. Connect the CDN / public domain and set ${storage.provider.toUpperCase()}_PUBLIC_URL.`,
  )
} catch (e) {
  console.log(`  note  viewers' address could not be reached: ${pub}\n        ${e.cause?.code || e.message}`)
}

await step('delete the test files', async () => {
  const n = await storage.removePrefix(dir)
  if ((await storage.list(dir)).length) throw new Error('files are still there')
  return `${n} files`
})

fs.rmSync(tmp, { recursive: true, force: true })
server?.close()
console.log(failed ? `\n${failed} step(s) failed.\n` : '\nAll steps passed.\n')
process.exit(failed ? 1 : 0)
