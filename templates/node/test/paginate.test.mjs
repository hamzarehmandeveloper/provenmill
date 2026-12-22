import { test } from 'node:test'
import assert from 'node:assert/strict'
import { paginate } from '../src/paginate.mjs'

test('describes the first, middle and last page', () => {
  assert.deepEqual(paginate(45, 1, 20), { start: 0, pages: 3, hasNext: true, hasPrevious: false })
  assert.deepEqual(paginate(45, 2, 20), { start: 20, pages: 3, hasNext: true, hasPrevious: true })
  assert.deepEqual(paginate(45, 3, 20), { start: 40, pages: 3, hasNext: false, hasPrevious: true })
})

test('accepts the smallest page and size, and nothing below them', () => {
  assert.equal(paginate(1, 1, 1).pages, 1)
  assert.throws(() => paginate(45, 0, 20), RangeError)
  assert.throws(() => paginate(45, 1, 0), RangeError)
})
