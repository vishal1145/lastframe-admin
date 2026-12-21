// Admin sign-in. There is one admin: the email and the password's hash live in server/.env (set them with
// `npm run admin:set`). A correct sign-in gets a JWT, a signed pass that ends by itself after ADMIN_SESSION_HOURS;
// every /api/admin request must carry it as  Authorization: Bearer <token>.
import '../config/env.js'
import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { SignJWT, jwtVerify } from 'jose'

const scrypt = promisify(crypto.scrypt)
const N = 16384, KEYLEN = 64

// The stored form is  scrypt:N:salt:hash  - the password itself is never kept anywhere.
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { N })
  return `scrypt:${N}:${salt.toString('hex')}:${hash.toString('hex')}`
}
async function passwordMatches(password, stored) {
  const [kind, n, salt, hash] = String(stored).split(':')
  if (kind !== 'scrypt' || !salt || !hash || !(+n >= 16384 && +n <= 1048576)) return false
  const want = Buffer.from(hash, 'hex')
  const got = await scrypt(String(password).normalize('NFKC'), Buffer.from(salt, 'hex'), want.length, { N: +n, maxmem: 256 * 1024 * 1024 })
  return want.length > 0 && crypto.timingSafeEqual(got, want)
}

const cfg = () => {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase()
  const hash = (process.env.ADMIN_PASSWORD_HASH || '').trim()
  const secret = (process.env.JWT_SECRET || '').trim()
  return email && hash && secret.length >= 32 ? { email, hash, key: new TextEncoder().encode(secret) } : null
}
const HOURS = Math.min(Math.max(Number(process.env.ADMIN_SESSION_HOURS) || 8, 1), 72)
const ISSUER = 'lastframe'
const notSetUp = (res) => res.status(503).json({ error: 'admin_not_set_up', message: 'No admin yet. Run: npm run admin:set' })

// Slows down password guessing: after 8 wrong tries from one address, that address waits 15 minutes.
const WINDOW = 15 * 60 * 1000, MAX_FAILS = 8
const fails = new Map()
setInterval(() => { const now = Date.now(); for (const [ip, f] of fails) if (f.until < now) fails.delete(ip) }, 60000).unref()

export async function login(req, res) {
  const c = cfg()
  if (!c) return notSetUp(res)
  const ip = req.ip || 'unknown'
  const f = fails.get(ip)
  if (f && f.until > Date.now() && f.count >= MAX_FAILS) {
    res.set('Retry-After', String(Math.ceil((f.until - Date.now()) / 1000)))
    return res.status(429).json({ error: 'too_many_tries', message: 'Too many wrong tries. Wait 15 minutes.' })
  }
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  // the password is checked even when the email is wrong, so the answer takes the same time either way
  const passOk = password.length <= 200 && (await passwordMatches(password, c.hash))
  const emailOk = email.length === c.email.length && crypto.timingSafeEqual(Buffer.from(email), Buffer.from(c.email))
  if (!passOk || !emailOk) {
    const cur = f && f.until > Date.now() ? f : { count: 0, until: Date.now() + WINDOW }
    cur.count++
    fails.set(ip, cur)
    return res.status(401).json({ error: 'wrong_login', message: 'Wrong email or password.' })
  }
  fails.delete(ip)
  const token = await new SignJWT({ role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setSubject(c.email).setIssuer(ISSUER).setIssuedAt().setExpirationTime(`${HOURS}h`).sign(c.key)
  res.set('Cache-Control', 'no-store')
  res.json({ token, expiresInSeconds: HOURS * 3600, email: c.email })
}

// Put in front of every admin route.
export async function requireAdmin(req, res, next) {
  const c = cfg()
  if (!c) return notSetUp(res)
  const m = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(req.headers.authorization || '')
  try {
    if (!m) throw new Error('no token')
    const { payload } = await jwtVerify(m[1], c.key, { algorithms: ['HS256'], issuer: ISSUER })
    // a pass made for an earlier admin email stops working when the email in .env changes
    if (payload.role !== 'admin' || payload.sub !== c.email) throw new Error('not the admin')
    req.admin = { email: payload.sub }
    res.set('Cache-Control', 'no-store')
    next()
  } catch {
    res.status(401).json({ error: 'sign_in_needed', message: 'Sign in again.' })
  }
}
