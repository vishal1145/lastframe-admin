// Ek PUT with progress bar. fetch() upload-progress nahi deta, XMLHttpRequest deta hai.
function put(url, blob, headers, onProgress, signal) {
  return new Promise((ok, bad) => {
    const x = new XMLHttpRequest()
    x.open('PUT', url)
    for (const [k, v] of Object.entries(headers || {})) x.setRequestHeader(k, v)

    x.upload.onprogress = (e) => onProgress(e.loaded)
    x.onload = () =>
      x.status >= 200 && x.status < 300
        ? ok(x.getResponseHeader('ETag'))
        : bad(new Error(`Storage answered ${x.status}.`))
    x.onerror = () => bad(new Error('Storage refused connection (bucket CORS rule missing?).'))
    x.onabort = () => bad(new DOMException('stopped', 'AbortError'))

    signal.addEventListener('abort', () => x.abort(), { once: true })
    x.send(blob)
  })
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// File ko storage pe bhejo.
// handlers = { start, getParts, complete }  (api.js se, ek film ki id pe bound)
// opts     = { onProgress(0-100), signal }
export async function uploadFile(file, handlers, { onProgress = () => {}, signal } = {}) {
  const report = (done) => onProgress(Math.min(100, (done / file.size) * 100))
  report(0)

  // step 1: backend se upload ka address lo (single ya parts)
  const { upload: u } = await handlers.start(file.name, file.size)

  let parts
  if (u.mode === 'single') {
    // chhota file -> ek hi PUT
    await put(u.url, file, u.headers, report, signal)
  } else {
    // bada file -> tukdon me, 3 ek saath, fail hua to dobara (4 tak)
    const sent = new Array(u.partCount).fill(0)
    parts = new Array(u.partCount)
    let next = 0

    const worker = async () => {
      while (next < u.partCount) {
        const i = next++
        const n = i + 1
        const blob = file.slice(i * u.partSize, Math.min(file.size, n * u.partSize))

        for (let tries = 1; ; tries++) {
          try {
            const { urls } = await handlers.getParts([n])
            const etag = await put(urls[n], blob, {}, (loaded) => {
              sent[i] = loaded
              report(sent.reduce((a, b) => a + b, 0))
            }, signal)
            if (!etag) throw new Error('No ETag receipt (expose ETag in bucket CORS).')
            parts[i] = { partNumber: n, etag }
            sent[i] = blob.size
            break
          } catch (err) {
            // cancel pe, 4 try ke baad, ya ETag/CORS problem pe -> haar maano
            if (signal?.aborted || tries >= 4 || /ETag/.test(err.message)) throw err
            sent[i] = 0
            await wait(1000 * tries) // har retry se pehle thoda zyada ruko
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, u.partCount) }, worker))
  }

  // step 3: "file pahunch gayi" -> backend verify karke film 'uploaded' kar deta hai
  const { video } = await handlers.complete(parts)
  return video
}