import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hashPassword, verifyPassword } from '../services/password.js'

test('a password matches its own hash and nothing else', async () => {
  const stored = await hashPassword('correct horse battery staple')
  assert.match(stored, /^scrypt:16384:[0-9a-f]{32}:[0-9a-f]{128}$/)
  assert.equal(await verifyPassword('correct horse battery staple', stored), true)
  assert.equal(await verifyPassword('correct horse battery stapl', stored), false)
  assert.equal(await verifyPassword('', stored), false)
})

test('two hashes of the same password differ (a fresh salt each time)', async () => {
  assert.notEqual(await hashPassword('same'), await hashPassword('same'))
})

test('unicode spellings of the same text are one password', async () => {
  const stored = await hashPassword('caf\u00e9') // é as one character
  assert.equal(await verifyPassword('cafe\u0301', stored), true) // e + combining accent
})

test('a malformed stored value never matches', async () => {
  for (const bad of ['', 'plain', 'scrypt:16384:zz', 'scrypt:1024:00:00', 'bcrypt:16384:00:00', null, undefined]) {
    assert.equal(await verifyPassword('anything', bad), false, `stored = ${String(bad)}`)
  }
})
