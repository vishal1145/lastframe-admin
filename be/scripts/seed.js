import { pool, query } from '../config/db.js'
import { VideoStatus } from '../videoStatus.js'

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
  for (const [index, film] of films.entries()) {
    const result = await query(
      `insert into videos (slug, title, category, kind, duration_seconds, status, sort_order, published_at)
       values ($1, $2, $3, $4, $5, '${VideoStatus.Ready}', $6, now()) on conflict (slug) do nothing`,
      [film.slug, film.title, film.category, film.kind, film.seconds, (index + 1) * 10],
    )
    added += result.rowCount
    console.log(`  ${result.rowCount ? 'added' : 'there'}  ${film.title}`)
  }
  console.log(`\n${added} film(s) added.`)
} finally {
  await pool.end()
}
