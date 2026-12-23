import crypto from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(crypto.scrypt)

const SCRYPT_COST = 16384
const MIN_COST = 16384
const MAX_COST = 1048576
const KEY_LENGTH = 64
const MAX_MEMORY = 256 * 1024 * 1024

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = await scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, { N: SCRYPT_COST })
  return `scrypt:${SCRYPT_COST}:${salt.toString('hex')}:${hash.toString('hex')}`
}

export async function verifyPassword(password, stored) {
  const [kind, cost, saltHex, hashHex] = String(stored).split(':')
  const n = Number(cost)
  if (kind !== 'scrypt' || !saltHex || !hashHex || !(n >= MIN_COST && n <= MAX_COST)) return false

  const expected = Buffer.from(hashHex, 'hex')
  if (expected.length === 0) return false
  const actual = await scrypt(String(password).normalize('NFKC'), Buffer.from(saltHex, 'hex'), expected.length, {
    N: n,
    maxmem: MAX_MEMORY,
  })
  return crypto.timingSafeEqual(actual, expected)
}
