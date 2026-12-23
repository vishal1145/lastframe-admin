import { test } from 'node:test'
import assert from 'node:assert/strict'
import { text, slugify, clock } from '../utils/text.js'

test('text() trims and refuses what is not short text', () => {
  assert.equal(text('  Barbarik ', 20), 'Barbarik')
  assert.equal(text('', 20), '')
  assert.equal(text('x'.repeat(21), 20), null)
  assert.equal(text(42, 20), null)
  assert.equal(text(undefined, 20), null)
})

test('slugify() makes a URL-safe slug', () => {
  assert.equal(slugify('The Broken Wheel!'), 'the-broken-wheel')
  assert.equal(slugify('  Nivara   Cream  '), 'nivara-cream')
  assert.equal(slugify('Caf\u00e9 Noir'), 'cafe-noir')
  assert.equal(slugify('---'), '')
  assert.equal(slugify('a'.repeat(70)).length, 60)
  assert.equal(slugify(`${'a'.repeat(59)}-bc`), 'a'.repeat(59)) // the cut never leaves a trailing dash
})

test('clock() writes seconds as mm:ss', () => {
  assert.equal(clock(0), '00:00')
  assert.equal(clock(83), '01:23')
  assert.equal(clock(3599), '59:59')
  assert.equal(clock(null), null)
  assert.equal(clock(undefined), null)
})
