const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILS = 8

export function createLoginThrottle({ windowMs = WINDOW_MS, maxFails = MAX_FAILS, now = Date.now } = {}) {
  const attempts = new Map()

  function blockedFor(address) {
    const entry = attempts.get(address)
    if (!entry || entry.count < maxFails || entry.until <= now()) return 0
    return Math.ceil((entry.until - now()) / 1000)
  }

  function recordFailure(address) {
    const current = attempts.get(address)
    const entry = current && current.until > now() ? current : { count: 0, until: now() + windowMs }
    entry.count++
    if (entry.count >= maxFails) entry.until = now() + windowMs
    attempts.set(address, entry)
  }

  function clear(address) {
    attempts.delete(address)
  }

  function sweep() {
    const nowMs = now()
    for (const [address, entry] of attempts) if (entry.until < nowMs) attempts.delete(address)
  }

  return { blockedFor, recordFailure, clear, sweep, size: () => attempts.size }
}
