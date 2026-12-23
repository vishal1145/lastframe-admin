// Brings the database tables up to date: runs every file in migrations/ that has not run yet, in name order.
// Safe to run again and again. Never edit a migration that has already run somewhere: add a new numbered file.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from '../config/db.js'

const dir = fileURLToPath(new URL('../migrations/', import.meta.url))

const client = await pool.connect()
let failed = false
try {
  // one migrator at a time, even if two servers start together
  await client.query('select pg_advisory_lock(727001)')
  await client.query(
    'create table if not exists schema_migrations (name text primary key, run_at timestamptz not null default now())',
  )
  const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name))
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
  let ran = 0
  for (const name of files) {
    if (done.has(name)) continue
    const sql = fs.readFileSync(path.join(dir, name), 'utf8')
    await client.query('begin')
    try {
      await client.query(sql)
      await client.query('insert into schema_migrations (name) values ($1)', [name])
      await client.query('commit')
    } catch (err) {
      await client.query('rollback')
      throw new Error(`${name}: ${err.message}`, { cause: err })
    }
    console.log(`  ran   ${name}`)
    ran++
  }
  console.log(ran ? `\n${ran} migration(s) run.` : 'Database is already up to date.')
} catch (err) {
  failed = true
  console.error('\nMigration failed:', err.message)
} finally {
  await client.query('select pg_advisory_unlock(727001)').catch(() => {})
  client.release()
  await pool.end()
}
if (failed) process.exit(1)
