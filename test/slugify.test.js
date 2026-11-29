import test from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../lib/scaffold.js'

test('slugify keeps an ASCII title readable', () => {
  assert.equal(slugify('Login Page Redesign'), 'login-page-redesign')
})

test('slugify strips punctuation and collapses runs', () => {
  assert.equal(slugify('  Fix: login (v2)!!  '), 'fix-login-v2')
})

test('a title mixing CJK and ASCII gets a content hash tag', () => {
  assert.match(slugify('记账 App'), /^app-[0-9a-f]{4}$/)
})

test('a CJK-only title still becomes a stable, unique slug', () => {
  const first = slugify('记账应用')
  const second = slugify('记账应用')
  assert.match(first, /^task-[0-9a-f]{4}$/)
  assert.equal(first, second)
  assert.notEqual(first, slugify('报销应用'))
})

test('slugify caps the length', () => {
  const slug = slugify('a'.repeat(120))
  assert.ok(slug.length <= 40)
})
