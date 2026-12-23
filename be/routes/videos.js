import { Router } from 'express'
import * as films from '../controllers/publicVideos.js'

const router = Router()

router.get('/', films.list)
router.get('/:id', films.one)
router.post('/:id/playback', films.playback)

export default router
