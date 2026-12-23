// Slows down password guessing: after MAX_FAILS wrong tries from one address, that address waits WINDOW_MS.
// Kept in memory, per process; a restart forgets it, which is fine for one admin.
const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILS = 8

export function createLoginThrottle({ windowMs = WINDOW_MS, maxFails = MAX_FAILS, now = Date.now } = {}) {
  const attempts = new Map() // address -> { count, until }

  // Seconds the address still has to wait, or 0 when it may try.
  function blockedFor(address) {
    const entry = attempts.get(address)
    if (!entry || entry.count < maxFails || entry.until <= now()) return 0
    return Math.ceil((entry.until - now()) / 1000)
  }

  function recordFailure(address) {
    const current = attempts.get(address)
    const entry = current && current.until > now() ? current : { count: 0, until: now() + windowMs }
    entry.count++
    // the wait starts at the try that filled the quota, so "wait 15 minutes" is true
    if (entry.count >= maxFails) entry.until = now() + windowMs
    attempts.set(address, entry)
  }

  function clear(address) {
    attempts.delete(address)
  }

  // Forgets addresses whose wait has passed. Call it now and then so the map does not grow.
  function sweep() {
    const t = now()
    for (const [address, entry] of attempts) if (entry.until < t) attempts.delete(address)
  }

  return { blockedFor, recordFailure, clear, sweep, size: () => attempts.size }
}
