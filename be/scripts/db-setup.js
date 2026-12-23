// One-time set-up on a computer that has PostgreSQL installed: creates the login and the database named in DATABASE_URL.
// It runs `sudo -u postgres …`, so it asks for your computer password. Safe to run again.
// On a hosted database (RDS, Neon, Supabase…) skip this: the host creates the database for you.
import '../config/env.js'
import { spawnSync } from 'node:child_process'

const raw = (process.env.DATABASE_URL || '').trim()
if (!raw) {
  console.error('DATABASE_URL is empty in server/.env')
  process.exit(1)
}
const u = new URL(raw)
const user = decodeURIComponent(u.username)
const pass = decodeURIComponent(u.password)
const name = decodeURIComponent(u.pathname.slice(1))
const port = u.port || '5432'

if (!['localhost', '127.0.0.1', '::1'].includes(u.hostname)) {
  console.error(`DATABASE_URL points at ${u.hostname}, not this computer. Nothing done.`)
  process.exit(1)
}
const plain = /^[a-z_][a-z0-9_]*$/
if (!plain.test(user) || !plain.test(name)) {
  console.error('The user and database names in DATABASE_URL must be lowercase letters, digits and _ only.')
  process.exit(1)
}
if (!pass) {
  console.error('DATABASE_URL has no password.')
  process.exit(1)
}

const lit = (s) => `'${s.replace(/'/g, "''")}'`
const psql = (sql, quiet) =>
  spawnSync('sudo', ['-u', 'postgres', 'psql', '-p', port, '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql], {
    stdio: quiet ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
  })
const must = (r, what) => {
  if (r.status !== 0) {
    console.error(`\nCould not ${what}.`)
    process.exit(1)
  }
}

const hasRole = psql(`select 1 from pg_roles where rolname = ${lit(user)}`, true)
must(hasRole, 'reach PostgreSQL')
must(
  psql(`${hasRole.stdout.trim() === '1' ? 'alter' : 'create'} role ${user} login password ${lit(pass)}`),
  'create the login',
)
console.log(`  ok    login "${user}"`)

const hasDb = psql(`select 1 from pg_database where datname = ${lit(name)}`, true)
must(hasDb, 'reach PostgreSQL')
if (hasDb.stdout.trim() !== '1') must(psql(`create database ${name} owner ${user}`), 'create the database')
console.log(`  ok    database "${name}"`)
console.log('\nDone. Next: npm run db:migrate')
