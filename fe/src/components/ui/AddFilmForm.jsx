import { useState } from 'react'

export function AddFilmForm({ onAdd, onCancel }) {
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function onSubmit(e) {
    e.preventDefault()          // don't reload the page
    const name = title.trim()
    if (!name) return           // empty title -> do nothing

    setBusy(true)
    setError('')
    try {
      await onAdd(name)         // create the film (parent closes this panel on success)
      setTitle('')
    } catch {
      setError('Could not add film.')
      setBusy(false)
    }
  }

  return (
    <form className="add-film" onSubmit={onSubmit}>
      <input
        type="text"
        placeholder="New film title…"
        value={title}
        onChange={e => setTitle(e.target.value)}
        autoFocus
      />
      <button type="submit" disabled={busy || !title.trim()}>
        {busy ? 'Adding…' : 'Create'}
      </button>
      {onCancel && (
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      )}
      {error && <span className="error">{error}</span>}
    </form>
  )
}
