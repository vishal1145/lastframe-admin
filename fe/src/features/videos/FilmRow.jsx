import { useState, useRef } from 'react'
import { uploadFile } from '../../services/upload.js'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx'
import {
  startUpload, getPartUrls, completeUpload, cancelUpload,
  updateVideo, deleteVideo, reprocess,
} from './api.js'

// status ke liye padhne-layak shabd
const STATUS = {
  draft: 'No file yet',
  uploading: 'Uploading',
  uploaded: 'Uploaded · waiting to be processed',
  processing: 'Processing',
  ready: 'Ready',
  failed: 'Failed',
}

// bytes ko friendly units me
const size = (b) =>
  b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB`
  : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB`
  : `${Math.max(1, Math.round(b / 1e3))} KB`

export function FilmRow({ video, onChange, onRemove }) {
  const [progress, setProgress] = useState(null) // null = koi upload nahi chal raha
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false) // delete confirm modal khula hai?
  const ctlRef = useRef(null)                     // cancel ke liye AbortController

  const uploading = progress !== null
  const busy = uploading || video.status === 'processing'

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

  // ---- publish on/off ----
  async function togglePublish() {
    try {
      const { video: v } = await updateVideo(video.id, { published: !video.published })
      onChange(v)
    } catch { setError('Could not update publish status.') }
  }

  // ---- fail hui film dobara process ----
  async function retry() {
    try {
      const { video: v } = await reprocess(video.id)
      onChange(v)
    } catch { setError('Could not reprocess.') }
  }

  // ---- delete (confirm modal ke baad) ----
  async function remove() {
    setConfirming(false)
    try {
      await deleteVideo(video.id)
      onRemove(video.id)
    } catch { setError('Could not delete.') }
  }

  return (
    <div className="film-row">
      <div className="film-main">
        <strong>{video.title}</strong>
        <span className={`badge ${video.status}`}>{STATUS[video.status] || video.status}</span>
        {video.published && <span className="badge pub">Published</span>}
      </div>

      <div className="film-sub">
        {video.source
          ? `Original: ${video.source.name} (${size(video.source.size)})`
          : 'No original uploaded.'}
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

        <button onClick={togglePublish} disabled={busy}>
          {video.published ? 'Unpublish' : 'Publish'}
        </button>

        {video.status === 'failed' && (
          <button onClick={retry} disabled={busy}>Reprocess</button>
        )}

        <button onClick={() => setConfirming(true)} disabled={busy} className="danger">Delete</button>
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