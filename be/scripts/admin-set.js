// Sets (or changes) the admin's email and password. Run: npm run admin:set
// Writes ADMIN_EMAIL, ADMIN_PASSWORD_HASH and, the first time, JWT_SECRET into be/.env. The password itself is
// not stored anywhere, only its hash. Restart the server afterwards.
import fs from 'node:fs'
import crypto from 'node:crypto'
import readline from 'node:readline'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { hashPassword } from '../services/password.js'

const file = fileURLToPath(new URL('../.env', import.meta.url))
if (!fs.existsSync(file)) {
  console.error('be/.env is missing. First: cp .env.example .env')
  process.exit(1)
}
if (!process.stdin.isTTY) {
  console.error('Run this in a terminal, so the password can be typed without showing.')
  process.exit(1)
}

// what is typed is echoed through this stream, which goes quiet while a password is being typed
let hidden = false
const out = new Writable({
  write(chunk, enc, done) {
    if (!hidden) process.stdout.write(chunk)
    done()
  },
})
const rl = readline.createInterface({ input: process.stdin, output: out, terminal: true })
// lines are queued, so one typed (or pasted) ahead of its question is not lost
const lines = [],
  waiting = []
rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)))
rl.on('close', () => {
  for (const w of waiting) w(null)
})
const ask = async (q, hide) => {
  process.stdout.write(q)
  hidden = !!hide
  const a = lines.length ? lines.shift() : await new Promise((done) => waiting.push(done))
  hidden = false
  if (hide) process.stdout.write('\n')
  if (a === null) throw new Error('Stopped.')
  return a
}

let failed = false
try {
  const email = (await ask('Admin email: ')).trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new Error('That is not an email address.')
  const pass = await ask('Password (at least 12 characters, not shown while typing): ', true)
  if (pass.length < 12 || pass.length > 200) throw new Error('The password must be 12 to 200 characters.')
  if ((await ask('Password again: ', true)) !== pass) throw new Error('The two passwords are not the same.')

  let env = fs.readFileSync(file, 'utf8')
  const set = (k, v) => {
    const line = `${k}=${v}`
    env = new RegExp(`^${k}=.*$`, 'm').test(env)
      ? env.replace(new RegExp(`^${k}=.*$`, 'm'), () => line)
      : `${env.replace(/\n*$/, '\n')}${line}\n`
  }
  if (!/^ADMIN_EMAIL=/m.test(env))
    env = `${env.replace(/\n*$/, '\n')}\n# ---- Admin sign-in (written by: npm run admin:set) ----\n`
  set('ADMIN_EMAIL', email)
  set('ADMIN_PASSWORD_HASH', await hashPassword(pass))
  // changing the secret signs everyone out, so it is made once and then kept
  if (!/^JWT_SECRET=.{32,}$/m.test(env)) set('JWT_SECRET', crypto.randomBytes(48).toString('hex'))
  fs.writeFileSync(file, env, { mode: 0o600 })
  fs.chmodSync(file, 0o600) // readable by you only
  console.log(`\nSaved. Admin is ${email}. Restart the server (npm start), then open /admin.`)
} catch (err) {
  failed = true
  console.error(`\n${err.message} Nothing was changed.`)
} finally {
  rl.close()
}
if (failed) process.exit(1)
