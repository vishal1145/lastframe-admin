// Small text helpers shared by the controllers. Pure functions, no I/O.

// A trimmed string no longer than max, or null when the value is missing, too long, or not text.
export function text(value, max) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length <= max ? trimmed : null
}

// Turns a title into a URL-safe slug: "The Broken Wheel!" -> "the-broken-wheel".
export function slugify(input) {
  return String(input)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // drop the accent marks that NFKD split off
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-') // every run of other characters becomes one dash
    .replace(/^-+|-+$/g, '') // no leading or trailing dash
    .slice(0, 60) // keep it short
    .replace(/-+$/, '') // the slice above may have left a trailing dash
}

// Seconds as mm:ss: 83 -> "01:23". null stays null.
export function clock(seconds) {
  if (seconds == null) return null
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0')
  const rest = String(seconds % 60).padStart(2, '0')
  return `${minutes}:${rest}`
}
