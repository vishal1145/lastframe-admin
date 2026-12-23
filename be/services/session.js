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

export async function readSession(token) {
  const admin = adminConfig()
  const { payload } = await jwtVerify(token, admin.key, { algorithms: [ALGORITHM], issuer: ISSUER })
  if (payload.role !== 'admin' || payload.sub !== admin.email) throw new Error('not the admin')
  return { email: payload.sub }
}
