import { api } from '../../services/http.js'

// ---- films ki list / banana / badalna / delete ----

// films laao — q diya ho to backend title se search karta hai  ->  { videos: [...] }
export const listVideos = (q) =>
  api(q ? `/videos?q=${encodeURIComponent(q)}` : '/videos')

// nayi film (draft) banao  ->  { video }
export const createVideo = (data) => api('/videos', { method: 'POST', body: data })

// film ke details / order / published badlo  ->  { video }
export const updateVideo = (id, data) => api(`/videos/${id}`, { method: 'PATCH', body: data })

// film + uski saari files delete
export const deleteVideo = (id) => api(`/videos/${id}`, { method: 'DELETE' })

// ---- film ka file upload (4 step) ----

// step 1: "ye file bhejni hai"  ->  backend upload ka address deta hai
export const startUpload = (id, filename, size) =>
  api(`/videos/${id}/upload`, { method: 'POST', body: { filename, size } })

// step 2 (sirf bade file): in part-numbers ke liye address maango
export const getPartUrls = (id, partNumbers) =>
  api(`/videos/${id}/upload/parts`, { method: 'POST', body: { partNumbers } })

// step 3: "file pahunch gayi" -> backend verify karke film 'uploaded' kar deta hai
export const completeUpload = (id, parts) =>
  api(`/videos/${id}/upload/complete`, { method: 'POST', body: parts ? { parts } : {} })

// upload beech me chhodna ho to
export const cancelUpload = (id) =>
  api(`/videos/${id}/upload/cancel`, { method: 'POST' })

// fail hui film ko dobara FFmpeg se process karo
export const reprocess = (id) =>
  api(`/videos/${id}/process`, { method: 'POST' })