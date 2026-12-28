import { query } from '../config/db.js'
import { VideoStatus } from '../videoStatus.js'

const VISIBLE = `status = '${VideoStatus.Ready}' and published_at is not null and published_at <= now()`
const ID = /^[1-9]\d{0,14}$/
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

const first = ({ rows }) => rows[0] || null

export async function listAll(search) {
  if (!search) return (await query('select * from videos order by sort_order, id')).rows
  const term = `%${search.replace(/[\\%_]/g, '\\$&')}%`
  return (await query(`select * from videos where title ilike $1 escape '\\' order by sort_order, id`, [term])).rows
}

// every film the site may show, or only those of one category (the case does not matter)
export async function listVisible(category = '') {
  const where = category ? `${VISIBLE} and lower(category) = lower($1)` : VISIBLE
  return (await query(`select * from videos where ${where} order by sort_order, id`, category ? [category] : [])).rows
}

export async function findById(handle) {
  if (!ID.test(String(handle))) return null
  return first(await query('select * from videos where id = $1', [Number(handle)]))
}

export async function findVisible(handle) {
  const byNumber = ID.test(handle)
  if (!byNumber && !SLUG.test(handle)) return null
  const column = byNumber ? 'id' : 'slug'
  return first(
    await query(`select * from videos where ${VISIBLE} and ${column} = $1`, [byNumber ? Number(handle) : handle]),
  )
}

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

export async function update(id, set, args) {
  return first(
    await query(`update videos set ${set.join(', ')} where id = $${args.length + 1} returning *`, [...args, id]),
  )
}

export async function remove(id) {
  await query('delete from videos where id = $1', [id])
}

export async function queueForProcessing(id) {
  return first(
    await query(
      `update videos set status = '${VideoStatus.Uploaded}', error = null, attempts = 0, progress = null where id = $1 returning *`,
      [id],
    ),
  )
}

const CLEAR_UPLOAD =
  'upload_key = null, upload_id = null, upload_name = null, upload_size = null, upload_part_size = null'

export async function startUpload(id, { key, uploadId, name, size, partSize }) {
  return first(
    await query(
      `update videos set status = '${VideoStatus.Uploading}', error = null,
         upload_key = $2, upload_id = $3, upload_name = $4, upload_size = $5, upload_part_size = $6
       where id = $1 returning *`,
      [id, key, uploadId, name, size, partSize],
    ),
  )
}

export async function finishUpload(id) {
  return first(
    await query(
      `update videos set status = '${VideoStatus.Uploaded}', error = null, attempts = 0, progress = null,
         source_key = upload_key, source_name = upload_name, source_size = upload_size, ${CLEAR_UPLOAD}
       where id = $1 returning *`,
      [id],
    ),
  )
}

export async function clearUpload(video) {
  const status = video.source_key ? VideoStatus.Uploaded : VideoStatus.Draft
  return first(
    await query(`update videos set status = $2, ${CLEAR_UPLOAD} where id = $1 returning *`, [video.id, status]),
  )
}
