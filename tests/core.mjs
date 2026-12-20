import assert from 'node:assert/strict'
import test from 'node:test'
import { merge, same, safeImage, playbackProof } from '../ui/core.js'
test('IDs are scoped to each provider', () => {
  const a = { id: '1', source: 'ne' },
    b = { id: '1', source: 'qq' }
  assert(!same(a, b))
  assert.deepEqual(merge([[a, a], [b], []]), [a, b, a])
})
test('no false positive from a trial, seeking, or anonymous playback', () => {
  const t = { ms: 214000, vip: true },
    m = { authorized: true }
  for (const run of [
    [m, 30, 30, true],
    [m, 214, 96, true],
    [m, 214, 214, false],
    [m, NaN, 214, true],
    [{}, 214, 214, true],
  ]) {
    assert(!playbackProof(t, ...run).ok)
  }
  assert(playbackProof(t, m, 214, 213.9, true).ok)
})
test('untrusted album image URLs are not loaded', () => {
  assert(!safeImage('https://music.126.net.example.com/'))
  assert(!safeImage('file:///a'))
  assert(safeImage('http://p1.music.126.net/cover.jpg').startsWith('https://'))
})
