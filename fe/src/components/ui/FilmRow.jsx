import { useState, useRef } from 'react'
import { uploadFile } from '../../services/upload.js'
import { ConfirmDialog } from './ConfirmDialog.jsx'
import {
  startUpload, getPartUrls, completeUpload, cancelUpload,
  updateVideo, deleteVideo, reprocess,
} from '../../features/videos/api.js'

// status ke liye padhne-layak shabd
const STATUS = {
  draft: 'No file yet',
  uploading: 'Uploading',
  uploaded: 'Uploaded · waiting to be processed',
  processing: 'Processing',
  ready: 'Ready',
  failed: 'Failed',
}

// category = film kis type ki hai, site isi se padhti hai: "Ad" wali films lastframe.studio/ads pe dikhti hain
const CATEGORIES = ['Ad', 'Product Commercials', 'Animated Mythological Films', 'Cinematic Short Films', 'Cinematic Series']

// bytes ko friendly units me
const size = (b) =>
  b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB`
  : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB`
  : `${Math.max(1, Math.round(b / 1e3))} KB`

// seconds -> m:ss (sirf dikhane ke liye)
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

// file line: "name (size) · 1:24 · 1920×1080" — jo pata hai wahi dikhao
const fileLine = (v) => [
  `Original: ${v.source.name} (${size(v.source.size)})`,
  v.durationSeconds ? clock(v.durationSeconds) : null,
  v.width && v.height ? `${v.width}×${v.height}` : null,
].filter(Boolean).join(' · ')

export function FilmRow({ video, onChange, onRemove }) {
  const [progress, setProgress] = useState(null) // null = koi upload nahi chal raha
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false) // delete confirm modal khula hai?
  const [deleting, setDeleting] = useState(false)     // delete request chal rahi hai (S3 se files hatne me kuch second lagte hain)
  const ctlRef = useRef(null)                     // cancel ke liye AbortController

  const uploading = progress !== null
  const busy = uploading || deleting || video.status === 'processing'

  // ---- file choose -> upload ----
  async function onFile(e) {
    const file = e.target.files[0]
    e.target.value = ''           // same file dobara chunne ki ijaazat do
    if (!file) return

    const ctl = new AbortController()
    ctlRef.current = ctl
    setError('')
    setProgress(0)
    try {
      // upload.js ko is film ki id pe bound 3 function do
      const handlers = {
        start:    (name, sz) => startUpload(video.id, name, sz),
        getParts: (nums)     => getPartUrls(video.id, nums),
        complete: (parts)    => completeUpload(video.id, parts),
      }
      const updated = await uploadFile(file, handlers, {
        onProgress: setProgress,
        signal: ctl.signal,
      })
      onChange(updated)           // list me naya status (uploaded)
    } catch (err) {
      const stopped = err.name === 'AbortError'
      // adhoori upload server se hatao -> film wapas purani state me
      await cancelUpload(video.id).then(r => onChange(r.video)).catch(() => {})
      setError(stopped ? 'Upload cancelled.' : `Upload failed: ${err.message}`)
    } finally {
      setProgress(null)
      ctlRef.current = null
    }
  }

  const cancel = () => ctlRef.current?.abort()

  // ---- site par dikhao on/off (published = Work section me dikhega) ----
  async function togglePublish() {
    try {
      const { video: v } = await updateVideo(video.id, { published: !video.published })
      onChange(v)
    } catch { setError('Could not update site visibility.') }
  }

  // ---- Work section me order (chhota number pehle aata hai) ----
  async function saveOrder(e) {
    const n = parseInt(e.target.value, 10)
    if (!Number.isInteger(n) || n === video.sortOrder) return // badla nahi / galat value
    try {
      const { video: v } = await updateVideo(video.id, { sortOrder: n })
      onChange(v)
    } catch { setError('Could not save the order.') }
  }

  // ---- category ("Ad" = site ke Ad Studio page pe dikhegi) ----
  async function saveCategory(e) {
    try {
      const { video: v } = await updateVideo(video.id, { category: e.target.value })
      onChange(v)
    } catch { setError('Could not save the category.') }
  }

  // ---- site ki copy (2026-12-30; pehle website ke code me title se hardcoded thi, isliye nayi film pe kabhi nahi dikhti thi):
  //      "Concept film" = chip home page ke deck aur Ad Studio card pe · Line = Ad Studio card ke neeche ki ek line ----
  async function saveConcept(e) {
    try {
      const { video: v } = await updateVideo(video.id, { concept: e.target.checked })
      onChange(v)
    } catch { setError('Could not save the concept tag.') }
  }
  async function saveLine(e) {
    const line = e.target.value.trim()
    if (line === (video.description || '')) return // badla nahi
    try {
      const { video: v } = await updateVideo(video.id, { description: line })
      onChange(v)
    } catch { setError('Could not save the line.') }
  }

  // ---- fail hui film ko dobara process karna; ho jaane ke baad button hat jaata hai ----
  async function retry() {
    try {
      const { video: v } = await reprocess(video.id)
      onChange(v)
    } catch { setError('Could not reprocess.') }
  }

  // ---- delete (confirm modal ke baad) ----
  async function remove() {
    setConfirming(false)
    setDeleting(true)
    setError('')
    try {
      await deleteVideo(video.id)
      onRemove(video.id)             // row list se hat jaati hai
    } catch {
      setDeleting(false)
      setError('Could not delete. Refresh the page: it may be gone already.')
    }
  }

  return (
    <div className="film-row">
      <div className="film-poster">
        {video.poster
          ? <img src={video.poster} alt="" loading="lazy" />
          : <span className="film-poster-empty">No file</span>}
      </div>

      <div className="film-body">
      <div className="film-main">
        <strong>{video.title}</strong>
        <span className={`badge ${video.status}`}>{STATUS[video.status] || video.status}</span>
        {video.published && <span className="badge pub">On site</span>}
      </div>

      <div className="film-sub">
        {video.source ? fileLine(video) : 'No original uploaded.'}
      </div>

      <div className="film-copy">
        <label className="check" title="Shows the “Concept film” chip on this film, on the home page deck and on the Ad Studio card">
          <input type="checkbox" checked={!!video.concept} disabled={busy} onChange={saveConcept} />
          <span>Concept film</span>
        </label>
        <label className="order-field grow" title="One line about the film, shown under its card on the Ad Studio page">
          <span>Line</span>
          {/* key: list refresh pe server ki value dikhe */}
          <input key={video.description} type="text" defaultValue={video.description || ''} maxLength={200} disabled={busy}
            placeholder="One line under the card on /ads, e.g. “The crackle of the bag, and the reach for one more.”"
            onBlur={saveLine}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
        </label>
      </div>

      {uploading && (
        <div className="bar">
          <div className="track"><i style={{ width: `${progress}%` }} /></div>
          <span>{progress.toFixed(0)}%</span>
          <button onClick={cancel}>Cancel</button>
        </div>
      )}

      {error && <p className="error">{error}</p>}

      <div className="film-actions">
        <label className="file-btn">
          {video.source ? 'Replace file' : 'Choose file'}
          <input type="file" accept="video/*" hidden disabled={busy} onChange={onFile} />
        </label>

        <button onClick={togglePublish} disabled={busy} className={video.published ? 'pub-off' : 'pub-on'}>
          {video.published ? 'Hide from site' : 'Show on site'}
        </button>

        <label className="order-field" title="Lower number shows first in the site's Work section">
          <span>Order</span>
          {/* key: list refresh pe server ki value dikhe */}
          <input key={video.sortOrder} type="number" defaultValue={video.sortOrder ?? 0} disabled={busy}
            onBlur={saveOrder}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
        </label>

        <label className="order-field" title="“Ad” shows the film on the site's Ad Studio page">
          <span>Category</span>
          {/* key: server se nayi value aaye to select usi pe reset ho jata hai */}
          <select key={video.category} defaultValue={video.category} disabled={busy} onChange={saveCategory}>
            <option value="">None</option>
            {video.category && !CATEGORIES.includes(video.category) && <option value={video.category}>{video.category}</option>}
            {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>

        {video.status === 'failed' && (
          <button onClick={retry} disabled={busy}>Reprocess</button>
        )}

        <button onClick={() => setConfirming(true)} disabled={busy} className="danger">{deleting ? 'Deleting…' : 'Delete'}</button>
      </div>
      </div>

      <ConfirmDialog
        open={confirming}
        title={`Delete “${video.title}”?`}
        message="This permanently removes the film and all of its files."
        confirmLabel="Delete"
        danger
        onConfirm={remove}
        onCancel={() => setConfirming(false)}
      />
    </div>
  )
}