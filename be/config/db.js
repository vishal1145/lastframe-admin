import './env.js'
import pg from 'pg'

const url = (process.env.DATABASE_URL || '').trim()
if (!url)
  throw new Error('db: DATABASE_URL is empty in be/.env (e.g. postgres://lastframe:password@localhost:5432/lastframe)')

pg.types.setTypeParser(20, (value) => Number(value))

export const pool = new pg.Pool({
  connectionString: url,
  max: Number(process.env.DATABASE_POOL_MAX) || 10,
  ssl: process.env.DATABASE_SSL === '1' ? { rejectUnauthorized: process.env.DATABASE_SSL_STRICT !== '0' } : undefined,
})
pool.on('error', (error) => console.error('db: idle connection error:', error.message))

export const query = (sql, params) => pool.query(sql, params)

export async function transaction(run) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await run(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
