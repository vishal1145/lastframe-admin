// The public catalog API the site reads. The handlers live in controllers/publicVideos.js.
//   GET  /api/videos               every film the site may show, in order
//   GET  /api/videos/:id           one film, by its number or its slug
//   POST /api/videos/:id/playback  where its stream is (the viewer pressed play)
import { Router } from 'express'
import * as films from '../controllers/publicVideos.js'

const router = Router()

router.get('/', films.list)
router.get('/:id', films.one)
router.post('/:id/playback', films.playback)

export default router
