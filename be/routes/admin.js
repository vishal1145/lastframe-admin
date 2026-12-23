import express, { Router } from 'express'
import { login } from '../controllers/auth.js'
import * as films from '../controllers/adminVideos.js'
import { requireAdmin } from '../middleware/auth.js'

const router = Router()
router.use(express.json({ limit: '2mb' }))

router.post('/login', login)
router.use(requireAdmin)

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
