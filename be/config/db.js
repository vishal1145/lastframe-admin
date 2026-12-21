// The one PostgreSQL connection pool. Every query in the server goes through query() here.
import './env.js'
import pg from 'pg'

const url = (process.env.DATABASE_URL || '').trim()
if (!url) throw new Error('db: DATABASE_URL is empty in server/.env (e.g. postgres://lastframe:password@localhost:5432/lastframe)')

// bigint columns (ids) arrive as JS numbers instead of strings; our ids stay far below 2^53
pg.types.setTypeParser(20, (v) => Number(v))

export const pool = new pg.Pool({
  connectionString: url,
  max: Number(process.env.DATABASE_POOL_MAX) || 10,
  // a hosted database (RDS, Neon, Supabase…) needs TLS: set DATABASE_SSL=1 there. Local PostgreSQL does not.
  ssl: process.env.DATABASE_SSL === '1' ? { rejectUnauthorized: process.env.DATABASE_SSL_STRICT !== '0' } : undefined,
})
// a dropped idle connection must not crash the server
pool.on('error', (err) => console.error('db: idle connection error:', err.message))

export const query = (text, params) => pool.query(text, params)

// Runs fn inside one transaction: everything in it is saved together, or nothing is.
export async function transaction(fn) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const out = await fn(client)
    await client.query('commit')
    return out
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
