import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLoginThrottle } from '../services/loginThrottle.js'

const MINUTE = 60_000
const FIFTEEN_MINUTES = 15 * 60

// a clock the tests move by hand
const fakeClock = () => {
  let t = 1_000_000
  return { now: () => t, tick: (ms) => (t += ms) }
}

test('seven wrong tries do not block; the eighth blocks for 15 minutes', () => {
  const clock = fakeClock()
  const throttle = createLoginThrottle({ now: clock.now })
  for (let i = 0; i < 7; i++) throttle.recordFailure('1.2.3.4')
  assert.equal(throttle.blockedFor('1.2.3.4'), 0)
  throttle.recordFailure('1.2.3.4')
  assert.equal(throttle.blockedFor('1.2.3.4'), FIFTEEN_MINUTES)
})

test('the wait is counted from the try that filled the quota, not from the first wrong try', () => {
  const clock = fakeClock()
  const throttle = createLoginThrottle({ now: clock.now })
  for (let i = 0; i < 7; i++) throttle.recordFailure('ip')
  clock.tick(14 * MINUTE)
  throttle.recordFailure('ip')
  assert.equal(throttle.blockedFor('ip'), FIFTEEN_MINUTES)
})

test('the block ends when the window has passed, and a correct sign-in clears it at once', () => {
  const clock = fakeClock()
  const throttle = createLoginThrottle({ now: clock.now })
  for (let i = 0; i < 8; i++) throttle.recordFailure('ip')
  clock.tick(15 * MINUTE + 1)
  assert.equal(throttle.blockedFor('ip'), 0)

  for (let i = 0; i < 8; i++) throttle.recordFailure('ip')
  assert.ok(throttle.blockedFor('ip') > 0)
  throttle.clear('ip')
  assert.equal(throttle.blockedFor('ip'), 0)
})

test('wrong tries that are far apart do not add up', () => {
  const clock = fakeClock()
  const throttle = createLoginThrottle({ now: clock.now })
  for (let i = 0; i < 20; i++) {
    throttle.recordFailure('ip')
    clock.tick(16 * MINUTE)
  }
  assert.equal(throttle.blockedFor('ip'), 0)
})

test('addresses are counted apart, and sweep forgets the ones whose wait has passed', () => {
  const clock = fakeClock()
  const throttle = createLoginThrottle({ now: clock.now })
  for (let i = 0; i < 8; i++) throttle.recordFailure('a')
  throttle.recordFailure('b')
  assert.ok(throttle.blockedFor('a') > 0)
  assert.equal(throttle.blockedFor('b'), 0)
  assert.equal(throttle.size(), 2)

  clock.tick(16 * MINUTE)
  throttle.sweep()
  assert.equal(throttle.size(), 0)
})
