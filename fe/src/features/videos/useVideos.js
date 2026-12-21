import { useState, useEffect, useCallback } from 'react'
import { listVideos, createVideo } from './api.js'

export function useVideos(query = '') {
  const [videos, setVideos] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const term = query.trim()

  // backend se films laao — term diya ho to title search ke saath
  const refresh = useCallback(async () => {
    try {
      const { videos } = await listVideos(term)
      setVideos(videos)
      setError('')
    } catch {
      setError('Could not load films.')
    } finally {
      setLoading(false)
    }
  }, [term])

  // pehli baar + search term badalne par (debounced, taaki har keystroke pe call na ho)
  useEffect(() => {
    const t = setTimeout(refresh, 250)
    return () => clearTimeout(t)
  }, [refresh])

  // koi film upload/process ho rahi ho -> har 4 second refresh
  const busy = videos.some(v => v.status === 'processing' || v.status === 'uploading')
  useEffect(() => {
    if (!busy) return
    const t = setInterval(refresh, 4000)
    return () => clearInterval(t)   // busy khatam -> polling band
  }, [busy, refresh])

  // nayi film banao, list me add karo
  const addVideo = useCallback(async (title) => {
    const { video } = await createVideo({ title })
    setVideos(prev => [...prev, video])
    return video
  }, [])

  // ek film ka naya data list me set karo (upload/publish/edit ke baad)
  const replaceVideo = useCallback((video) => {
    setVideos(prev => prev.map(v => (v.id === video.id ? video : v)))
  }, [])

  // ek film list se hatao (delete ke baad)
  const removeVideo = useCallback((id) => {
    setVideos(prev => prev.filter(v => v.id !== id))
  }, [])

  return { videos, loading, error, refresh, addVideo, replaceVideo, removeVideo }
}
