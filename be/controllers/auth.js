import crypto from 'node:crypto'
import { verifyPassword } from '../services/password.js'
import { adminConfig, signSession, SESSION_HOURS } from '../services/session.js'
import { createLoginThrottle } from '../services/loginThrottle.js'
import { fail, notSetUp } from '../utils/http.js'

const MAX_PASSWORD_LENGTH = 200

const throttle = createLoginThrottle()
setInterval(() => throttle.sweep(), 60_000).unref()

const sameText = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

export async function login(req, res) {
  const admin = adminConfig()
  if (!admin) return notSetUp(res)

  const address = req.ip || 'unknown'
  const wait = throttle.blockedFor(address)
  if (wait) {
    res.set('Retry-After', String(wait))
    return fail(res, 429, 'too_many_tries', `Too many wrong tries. Wait ${Math.ceil(wait / 60)} minutes.`)
  }

  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  const passwordOk = password.length <= MAX_PASSWORD_LENGTH && (await verifyPassword(password, admin.passwordHash))
  const emailOk = sameText(email, admin.email)
  if (!passwordOk || !emailOk) {
    throttle.recordFailure(address)
    return fail(res, 401, 'wrong_login', 'Wrong email or password.')
  }

  throttle.clear(address)
  const token = await signSession(admin.email)
  res.set('Cache-Control', 'no-store')
  res.json({ token, expiresInSeconds: SESSION_HOURS * 3600, email: admin.email })
}
