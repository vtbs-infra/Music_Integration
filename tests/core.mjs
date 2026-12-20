import assert from 'node:assert/strict'
import test from 'node:test'
import {
  merge,
  same,
  safeImage,
  distinct,
  parseLyrics,
  lyricView,
  encodeList,
  decodeList,
  filterTracks,
} from '../ui/core.js'
import { TrackSelection, editLocalLists } from '../ui/selection.js'

test('selected rows follow sorting, forget hidden tracks and distinguish identical IDs from different sources', () => {
  const rows = ['ne', 'qq', 'kg'].map((source) => ({ source, id: '1' }))
  const pick = new TrackSelection()
  pick.toggle(rows, 2, true, false)
  pick.toggle(rows, 0, true, true)
  assert.deepEqual(pick.selected(rows), rows)
  pick.reconcile(rows.slice(0, 2))
  assert.deepEqual(pick.selected([...rows].reverse()), [rows[1], rows[0]])
  pick.invert(rows)
  assert.deepEqual(pick.selected(rows), [rows[2]])
  pick.all(rows, false)
  pick.toggle(rows, 1, true, true)
  assert.deepEqual(pick.selected(rows), [rows[1]])
  pick.reconcile([])
  assert.equal(pick.keys.size, 0)
})

test('one playlist update can move a selection without modifying the source objects or duplicating the target', () => {
  const [a, b, c] = ['ne', 'qq', 'kg'].map((source) => ({ source, id: '1' }))
  const before = [
    { id: 'a', songs: [a, b, c] },
    { id: 'b', songs: [b] },
    { id: 'c', songs: [] },
  ]
  const { lists, added } = editLocalLists(before, [c, b], { from: 'a', to: 'b' })
  assert.equal(added, 1)
  assert.deepEqual(
    lists.map((l) => l.songs),
    [[a], [b, c], []],
  )
  assert.deepEqual(
    before.map((l) => l.songs),
    [[a, b, c], [b], []],
  )
  assert.equal(lists[2], before[2])
  assert.throws(() => editLocalLists(before, [a], { from: 'a', to: 'a' }), /另一张/)
  assert.throws(() => editLocalLists(before, [a], { from: 'a', to: 'missing' }), /不存在/)
  assert.throws(() => editLocalLists(lists, [b], { from: 'a', to: 'b' }), /变化/)
})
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
test('lyrics remove metadata without losing untimed verses', () => {
  assert.deepEqual(lyricView('[ti:歌名]\n[ar:艺人]\n[by:作者]'), { lines: [], text: '' })
  assert.equal(
    lyricView('[al:专辑]\n{"t":0,"c":[]}\n第一行\n[副歌]\n第二行').text,
    '第一行\n[副歌]\n第二行',
  )
  assert.equal(lyricView({ lrc: '原文', trans: '翻译' }).text, '原文\n\n翻译')
})
test('bilingual lyrics pair nearby timestamps without shifting past gaps or repeating lines', () => {
  const { lines } = lyricView({
    lrc: '[00:00.20]Intro\n[00:03.00]First\n[00:06.00]Second\n[00:12.00]Last',
    trans:
      '[offset:100]\n[00:00.30]Intro\n[00:03.23]第一句\n[00:06.10]//\n[00:08.10]无关\n[00:11.99]最后一句',
  })
  assert.deepEqual(
    lines.map((l) => l.translation),
    [undefined, '第一句', undefined, '最后一句'],
  )
})
test('timestamp collisions do not hide later translations and untimed translations stay readable', () => {
  const withDuplicates = lyricView({ lrc: '[00:00]A\n[00:00]B\n[00:01]C', trans: '[00:01]丙' })
  assert.equal(withDuplicates.lines[2].translation, '丙')
  assert.equal(lyricView({ lrc: '[00:01]A', trans: '[ar:歌手]\n甲' }).text, '甲')
  assert.equal(lyricView('[00:00.00]\n[ti:标题]').text, '')
})
test('untrusted album image URLs are not loaded', () => {
  assert(!safeImage('https://music.126.net.example.com/'))
  assert(!safeImage('file:///a'))
  assert(safeImage('http://p1.music.126.net/cover.jpg').startsWith('https://'))
})

test('export only a local ID and reject paths and malformed IDs', () => {
  const local = {
    source: 'local',
    id: '0123456789abcdef',
    artist: '私密',
    title: '本地文件名',
    path: 'C:/Users/demo/song.flac',
  }
  for (const fmt of ['json', 'm3u']) {
    const data = encodeList('混播', [local, { source: 'qq', id: 'abc', title: 'track' }], fmt)
    assert.match(data, /soundweave:\/\/local\/0123456789abcdef/)
    assert.doesNotMatch(data, /Users|私密|本地文件名|song\.flac/)
    assert.deepEqual(
      decodeList(data, 'list').songs.map((v) => v.id),
      [local.id, 'abc'],
    )
  }
  for (const s of [
    'soundweave://local/..',
    'soundweave://local/abc',
    'file:///C:/system',
    'soundweave://local/0123456789abcdeZ',
  ]) {
    assert.throws(() => decodeList(s, 'list'))
  }
})
