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
  const live = videos.filter(v => v.published).length // sirf dikhane ke liye: kitni films site par hain

  // create the film, then close the add panel
  async function handleAdd(title) {
    await addVideo(title)
    setAdding(false)
  }

  return (
    <div className="film-list">
      <div className="page-head">
        <div>
          <h2 className="page-title">Films <b>{videos.length}</b></h2>
          <p className="page-meta">
            {term ? `matching “${term}”` : `${live} on site · ${videos.length - live} not on site`}
          </p>
        </div>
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
      </div>

      {adding && <AddFilmForm onAdd={handleAdd} onCancel={() => setAdding(false)} />}

      {error && <p className="error">{error}</p>}

      {videos.length === 0 ? (
        term
          ? <p className="muted">No films match “{query}”.</p>
          : <p className="muted">No films yet — click “Add film” to create one.</p>
      ) : (
        <div className="rows">
          {videos.map(v => (
            <FilmRow
              key={v.id}
              video={v}
              onChange={replaceVideo}
              onRemove={removeVideo}
            />
          ))}
        </div>
      )}
    </div>
  )
}
