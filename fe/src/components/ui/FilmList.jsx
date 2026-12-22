import { useState } from 'react'
import { useVideos } from '../../features/videos/useVideos.js'
import { AddFilmForm } from './AddFilmForm.jsx'
import { FilmRow } from './FilmRow.jsx'

export function FilmList() {
  const [query, setQuery] = useState('')   // search box text (backend ko jaata hai)
  const [adding, setAdding] = useState(false) // is the add panel open?
  const { videos, loading, error, addVideo, replaceVideo, removeVideo } = useVideos(query)

  if (loading) return <p className="muted">Loading films…</p>

  const term = query.trim()

  // create the film, then close the add panel
  async function handleAdd(title) {
    await addVideo(title)
    setAdding(false)
  }

  return (
    <div className="film-list">
      <div className="toolbar">
        <input
          type="text"
          className="search"
          placeholder="Search films…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <button type="button" className="add-toggle" onClick={() => setAdding(a => !a)}>
          {adding ? 'Close' : '+ Add film'}
        </button>
      </div>

      {adding && <AddFilmForm onAdd={handleAdd} onCancel={() => setAdding(false)} />}

      {error && <p className="error">{error}</p>}

      {videos.length === 0 ? (
        term
          ? <p className="muted">No films match “{query}”.</p>
          : <p className="muted">No films yet — click “Add film” to create one.</p>
      ) : (
        videos.map(v => (
          <FilmRow
            key={v.id}
            video={v}
            onChange={replaceVideo}
            onRemove={removeVideo}
          />
        ))
      )}
    </div>
  )
}
