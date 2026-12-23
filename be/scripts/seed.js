// Puts the five films the site shows today into the database, so the API has something to answer with.
// Details only: their files are still inside the website (public/video/work/), not in the storage yet, so `poster` and
// `clip` come back null until each film is uploaded. Safe to run again: a film that is already there is left alone.
import { pool, query } from '../config/db.js'

const films = [
  { slug: 'barbarik', title: 'Barbarik', category: 'Animated Mythological Films', kind: 'Animated film', seconds: 238 },
  { slug: 'snow-gate', title: 'Snow Gate', category: 'Cinematic Short Films', kind: 'Short film', seconds: 276 },
  { slug: 'apnamunshi', title: 'ApnaMunshi', category: 'Product Commercials', kind: 'App ad', seconds: 27 },
  { slug: 'brokergully', title: 'BrokerGully', category: 'Product Commercials', kind: 'App ad', seconds: 42 },
  {
    slug: 'the-broken-wheel',
    title: 'The Broken Wheel',
    category: 'Cinematic Series',
    kind: 'Series · Episode 01',
    seconds: 233,
  },
]

let added = 0
try {
  for (const [i, f] of films.entries()) {
    const r = await query(
      `insert into videos (slug, title, category, kind, duration_seconds, status, sort_order, published_at)
       values ($1, $2, $3, $4, $5, 'ready', $6, now()) on conflict (slug) do nothing`,
      [f.slug, f.title, f.category, f.kind, f.seconds, (i + 1) * 10],
    )
    added += r.rowCount
    console.log(`  ${r.rowCount ? 'added' : 'there'}  ${f.title}`)
  }
  console.log(`\n${added} film(s) added.`)
} finally {
  await pool.end()
}
