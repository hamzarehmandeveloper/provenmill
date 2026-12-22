import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matches } from '../src/glob.mjs'

test('** crosses directories, including zero of them', () => {
  assert.equal(matches('src/auth/login.js', ['**/auth/**']), true)
  assert.equal(matches('auth/login.js', ['**/auth/**']), true)
  assert.equal(matches('src/author/login.js', ['**/auth/**']), false)
})

test('* stays inside one directory', () => {
  assert.equal(matches('src/a.js', ['src/*.js']), true)
  assert.equal(matches('src/deep/a.js', ['src/*.js']), false)
})

test('dots are literal and braces list alternatives', () => {
  assert.equal(matches('README.md', ['*.{md,txt}']), true)
  assert.equal(matches('READMExmd', ['*.md']), false)
})

test('a bare directory name matches everything under it', () => {
  assert.equal(matches('src/auth/login.js', ['src/auth']), true)
  assert.equal(matches('src/auth2/login.js', ['src/auth']), false)
})

test('no patterns match nothing', () => {
  assert.equal(matches('a.js', []), false)
})
