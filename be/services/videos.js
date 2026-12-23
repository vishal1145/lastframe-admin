// Every SQL statement about films. Controllers call these functions and never write SQL themselves.
// Rows come back as they are in the table (snake_case); the controllers shape them for the client.
import { query } from '../config/db.js'

// only what the public may see: ready and published
const VISIBLE = `status = 'ready' and published_at is not null and published_at <= now()`
const ID = /^[1-9]\d{0,14}$/
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

const first = ({ rows }) => rows[0] || null

export async function listAll(search) {
  if (!search) return (await query('select * from videos order by sort_order, id')).rows
  // LIKE wildcards in the term are escaped so they match literally
  const term = `%${search.replace(/[\\%_]/g, '\\$&')}%`
  return (await query(`select * from videos where title ilike $1 escape '\\' order by sort_order, id`, [term])).rows
}

export async function listVisible() {
  return (await query(`select * from videos where ${VISIBLE} order by sort_order, id`)).rows
}

// Any film by its number; null when there is none or the handle is not a number.
export async function findById(handle) {
  if (!ID.test(String(handle))) return null
  return first(await query('select * from videos where id = $1', [Number(handle)]))
}

// A visible film by its number or its slug; null when there is none or the handle is not well-formed.
export async function findVisible(handle) {
  const byNumber = ID.test(handle)
  if (!byNumber && !SLUG.test(handle)) return null
  const column = byNumber ? 'id' : 'slug'
  return first(
    await query(`select * from videos where ${VISIBLE} and ${column} = $1`, [byNumber ? Number(handle) : handle]),
  )
}

// Inserts a draft film at the end of the order. Returns null when the slug is taken, so the caller can try another.
export async function createDraft({ slug, title, description, category, kind }) {
  return first(
    await query(
      `insert into videos (slug, title, description, category, kind, sort_order)
       values ($1, $2, $3, $4, $5, (select coalesce(max(sort_order), 0) + 10 from videos))
       on conflict (slug) do nothing returning *`,
      [slug, title, description, category, kind],
    ),
  )
}

// Applies prepared "column = $n" fragments and their values. The caller has validated them.
export async function update(id, set, args) {
  return first(
    await query(`update videos set ${set.join(', ')} where id = $${args.length + 1} returning *`, [...args, id]),
  )
}

export async function remove(id) {
  await query('delete from videos where id = $1', [id])
}

// Hands the film to the worker again: it picks up every 'uploaded' film and makes its stream.
export async function queueForProcessing(id) {
  return first(
    await query(
      `update videos set status = 'uploaded', error = null, attempts = 0, progress = null where id = $1 returning *`,
      [id],
    ),
  )
}

// ---------------------------------------------------------------- the upload-in-progress columns

const CLEAR_UPLOAD =
  'upload_key = null, upload_id = null, upload_name = null, upload_size = null, upload_part_size = null'

export async function startUpload(id, { key, uploadId, name, size, partSize }) {
  return first(
    await query(
      `update videos set status = 'uploading', error = null,
         upload_key = $2, upload_id = $3, upload_name = $4, upload_size = $5, upload_part_size = $6
       where id = $1 returning *`,
      [id, key, uploadId, name, size, partSize],
    ),
  )
}

// The uploaded file becomes the film's source; the upload columns are cleared and the worker takes over.
export async function finishUpload(id) {
  return first(
    await query(
      `update videos set status = 'uploaded', error = null, attempts = 0, progress = null,
         source_key = upload_key, source_name = upload_name, source_size = upload_size, ${CLEAR_UPLOAD}
       where id = $1 returning *`,
      [id],
    ),
  )
}

// Forgets an upload: the film goes back to 'uploaded' when it already has a source, else to 'draft'.
export async function clearUpload(video) {
  const status = video.source_key ? 'uploaded' : 'draft'
  return first(
    await query(`update videos set status = $2, ${CLEAR_UPLOAD} where id = $1 returning *`, [video.id, status]),
  )
}
