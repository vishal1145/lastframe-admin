// Put in front of every admin route: lets a request through only with a valid admin token
// (Authorization: Bearer <token>). Sign-in itself is controllers/auth.js; the token is services/session.js.
import { adminConfig, readSession } from '../services/session.js'
import { fail, notSetUp } from '../utils/http.js'

const BEARER = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/

export async function requireAdmin(req, res, next) {
  if (!adminConfig()) return notSetUp(res)
  const match = BEARER.exec(req.headers.authorization || '')
  try {
    if (!match) throw new Error('no token')
    req.admin = await readSession(match[1])
    res.set('Cache-Control', 'no-store')
    next()
  } catch {
    fail(res, 401, 'sign_in_needed', 'Sign in again.')
  }
}
