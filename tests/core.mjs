import assert from 'node:assert/strict'
import test from 'node:test'
import {
  merge,
  same,
  safeImage,
  distinct,
  parseLyrics,
  encodeList,
  decodeList,
  filterTracks,
} from '../ui/core.js'
test('IDs are scoped to each provider', () => {
  const a = { id: '1', source: 'ne' },
    b = { id: '1', source: 'qq' }
  assert(!same(a, b))
  assert.deepEqual(merge([[a, a], [b], []]), [a, b, a])
})
test('queue and playlist imports preserve platform identity, order and exclude URLs and secrets', () => {
  const a = {
    title: '夜晚 - <Live>',
    artist: '某某',
    ms: 65000,
    source: 'ne',
    id: '1',
    url: 'https://invalid.example',
    secret: 'DO_NOT_INCLUDE',
  }
  const b = { ...a, source: 'qq', vip: true, title: '夏天', ms: 34000 }
  assert.deepEqual(distinct([b, a, b, a]), [b, a])
  for (const format of ['json', 'm3u']) {
    const text = encodeList('歌单', [a, b], format)
    assert(!text.includes('DO_NOT_INCLUDE') && !text.includes('invalid.example'))
    const list = decodeList(text, 'list.' + format)
    assert.equal(list.name, '歌单')
    assert.deepEqual(
      list.songs.map((t) => [t.title, t.source, t.ms]),
      [
        [a.title, 'ne', 65000],
        ['夏天', 'qq', 34000],
      ],
    )
  }
  assert.throws(() => decodeList('file:///C:/test.mp3', 'x.m3u'))
  assert.deepEqual(filterTracks([a, b], { free: true }), [a])
  assert.deepEqual(filterTracks([a, b], { order: 'ms' }), [b, a])
  assert.deepEqual(filterTracks([a, b], { filter: 'live' }), [a])
})
test('line lyrics support offsets and repeated timestamps', () => {
  assert.deepEqual(parseLyrics('[offset:100]\n[01:00][00:01.10]a\n[ar:test]\n[00:02.100]b'), [
    { time: 1, text: 'a' },
    { time: 2, text: 'b' },
    { time: 59.9, text: 'a' },
  ])
})
test('untrusted album image URLs are not loaded', () => {
  assert(!safeImage('https://music.126.net.example.com/'))
  assert(!safeImage('file:///a'))
  assert(safeImage('http://p1.music.126.net/cover.jpg').startsWith('https://'))
})
