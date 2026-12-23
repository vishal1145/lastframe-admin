// The admin API: which address runs which handler. The handlers live in controllers/.
//
//   POST   /api/admin/login                         { email, password } -> { token }
//   GET    /api/admin/videos                        every film, whatever its status (?q= filters by title)
//   POST   /api/admin/videos                        { title, category?, kind?, description? } -> a new 'draft' film
//   PATCH  /api/admin/videos/:id                    change details, order, or published
//   DELETE /api/admin/videos/:id                    the film and all its files
//   POST   /api/admin/videos/:id/upload             { filename, size } -> where the browser sends the file
//   POST   /api/admin/videos/:id/upload/parts       { partNumbers } -> addresses for those parts (big files only)
//   POST   /api/admin/videos/:id/upload/complete    { parts? } -> checks the file arrived; film becomes 'uploaded'
//   POST   /api/admin/videos/:id/upload/cancel
//   POST   /api/admin/videos/:id/process            put the stored original through FFmpeg again (after a failure)
import express, { Router } from 'express'
import { login } from '../controllers/auth.js'
import * as films from '../controllers/adminVideos.js'
import { requireAdmin } from '../middleware/auth.js'

const router = Router()
router.use(express.json({ limit: '2mb' })) // a 20 GB upload reports up to 10,000 part receipts when it completes

router.post('/login', login)
router.use(requireAdmin) // every route below this line needs a valid admin token

router.get('/videos', films.list)
router.post('/videos', films.create)
router.patch('/videos/:id', films.update)
router.delete('/videos/:id', films.remove)

router.post('/videos/:id/upload', films.beginUpload)
router.post('/videos/:id/upload/parts', films.uploadPartUrls)
router.post('/videos/:id/upload/complete', films.completeUpload)
router.post('/videos/:id/upload/cancel', films.cancelUpload)
router.post('/videos/:id/process', films.reprocess)

export default router
