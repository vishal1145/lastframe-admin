// The admin's signed pass: a JWT that ends by itself after ADMIN_SESSION_HOURS.
// There is one admin. Its email, password hash and the signing secret live in be/.env (set with `npm run admin:set`).
import '../config/env.js'
import { SignJWT, jwtVerify } from 'jose'

const ISSUER = 'lastframe'
const ALGORITHM = 'HS256'
const MIN_SECRET_LENGTH = 32

export const SESSION_HOURS = Math.min(Math.max(Number(process.env.ADMIN_SESSION_HOURS) || 8, 1), 72)

function load() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase()
  const passwordHash = (process.env.ADMIN_PASSWORD_HASH || '').trim()
  const secret = (process.env.JWT_SECRET || '').trim()
  if (!email || !passwordHash || secret.length < MIN_SECRET_LENGTH) return null
  return { email, passwordHash, key: new TextEncoder().encode(secret) }
}

// The admin as configured, or null until `npm run admin:set` has been run (then restart). Read once: .env does not
// change while the server runs.
let config
export function adminConfig() {
  if (config === undefined) config = load()
  return config
}

export function signSession(email) {
  return new SignJWT({ role: 'admin' })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(email)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(adminConfig().key)
}

// Who the token belongs to, when it is valid. Throws otherwise.
export async function readSession(token) {
  const admin = adminConfig()
  const { payload } = await jwtVerify(token, admin.key, { algorithms: [ALGORITHM], issuer: ISSUER })
  // a pass made for an earlier admin email stops working when the email in .env changes
  if (payload.role !== 'admin' || payload.sub !== admin.email) throw new Error('not the admin')
  return { email: payload.sub }
}
