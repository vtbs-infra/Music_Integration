import assert from 'node:assert/strict'
import test from 'node:test'
import { createTransport } from '../ui/transport.js'
import { fadeFor } from '../ui/sound.js'
const a = { source: 'ne', id: '1', artist: '歌手', album: '同一张', ms: 45000 }
const b = { ...a, source: 'qq', id: '2' }
const flush = () => new Promise((r) => setImmediate(r))
function fixture() {
  const calls = [],
    events = {},
    started = [],
    errors = [],
    transitions = []
  let ends = 0
  const player = createTransport(
    {
      listen: (k, f) => {
        events[k] = f
      },
      command: async (act, args) => calls.push({ act, ...args }),
    },
    {
      quality: () => 'high',
      started: (t) => started.push(t.id),
      update() {},
      progress() {},
      failed: (reason, skip) => errors.push({ reason, skip }),
      transition: (t) => transitions.push(t.id),
      ended: () => ends++,
      notice: assert.fail,
    },
  )
  function event(name, serial = 1, extra = {}) {
    events['audio:' + name]({
      payload: {
        serial,
        info: { format: 'flac' },
        duration: 45,
        time: 7,
        played: 2.3,
        paused: false,
        loading: false,
        ...extra,
      },
    })
  }
  return { player, calls, event, started, errors, transitions, ends: () => ends }
}
test('new play ignores late states, errors and ends from an older track', async () => {
  const { player, calls, event, started, errors, ends } = fixture()
  player.open(a, 0, true)
  player.open(b, 12, false)
  event('state')
  event('ended')
  event('error')
  assert.equal(player.time, 12)
  assert(player.loading && player.paused)
  event('state', 2, { paused: true, time: 12, played: 0 })
  assert.deepEqual(started, [])
  player.resume()
  event('state', 2)
  event('state', 2)
  await flush()
  assert.deepEqual(started, ['2'])
  assert.deepEqual(errors, [])
  assert.equal(ends(), 0)
  assert.deepEqual(
    calls.map((c) => c.act),
    ['open', 'open', 'resume'],
  )
  assert.equal(calls[1].quality, 'high')
  assert.equal(calls[1].time, 12)
})
test('only automatic advancement may skip a failed track, once', () => {
  for (const advance of [true, false])
    for (const pause of [true, false]) {
      const { player, event, errors } = fixture()
      player.open(a, 0, true, { advance })
      if (pause) player.pause()
      event('error', 1, { message: '超时' })
      event('error')
      assert.deepEqual(errors, [{ reason: '超时', skip: advance && !pause }])
      assert(player.broken && player.paused)
    }
})
test('unsupported seek restarts from zero, while a network interruption keeps the position', async () => {
  for (const restart of [true, false]) {
    const { player, calls, event, errors } = fixture()
    player.open(a, 5, true, { advance: restart })
    event('state')
    player.seek(28)
    event('error', 1, { message: '失败', restart })
    event('state', 1, { time: 29 })
    assert(player.paused && player.broken && !player.loading)
    assert.equal(errors[0].skip, false)
    player.open(a, player.time)
    await flush()
    assert.equal(calls.at(-1).time, restart ? 0 : 28)
  }
})
test('a repeat seeks and resumes without requesting a fresh source', async () => {
  const { player, event, calls, ends } = fixture()
  player.open(a)
  event('state')
  event('ended')
  assert.equal(ends(), 1)
  player.seek(0)
  player.resume({ advance: true })
  await flush()
  assert.deepEqual(
    calls.map((c) => c.act),
    ['open', 'seek', 'resume'],
  )
  assert.equal(calls[1].time, 0)
  assert.equal(calls[2].serial, 1)
})
test('promote a preloaded deck exactly once, without reopening', async () => {
  const { player, event, calls, started, transitions } = fixture()
  player.open(a)
  event('state')
  player.preload(b, 4)
  player.preload(b, 4)
  event('transition', 1, { next: 2 })
  event('transition', 1, { next: 2 })
  event('state', 2)
  event('state', 1)
  await flush()
  assert.deepEqual(started, ['1', '2'])
  assert.deepEqual(transitions, ['2'])
  assert.deepEqual(
    calls.map((c) => c.act),
    ['open', 'preload'],
  )
  assert.equal(calls[1].next, 2)
})
test('queue edits and seek cancel obsolete preload while retaining the active deck', async () => {
  const { player, event, calls, transitions } = fixture()
  player.open(a)
  event('state')
  player.preload(b, 4)
  player.cancelPreload()
  event('transition', 1, { next: 2 })
  player.preload(b, 4)
  player.seek(20)
  event('transition', 1, { next: 3 })
  await flush()
  assert.deepEqual(transitions, [])
  assert.deepEqual(
    calls.map((c) => c.act),
    ['open', 'preload', 'cancelPreload', 'preload', 'seek'],
  )
  assert.equal(player.time, 20)
  player.stop()
  event('state')
  assert.equal(player.time, 0)
})
test('same album, manual switches and repeat-one respect fade options', () => {
  const prefs = { fade: 4, album: true, manual: false }
  assert.equal(fadeFor(a, b, prefs, false, 0), 0)
  prefs.album = false
  assert.equal(fadeFor(a, b, prefs, false, 0), 4)
  assert.equal(fadeFor(a, b, prefs, true, 0), 0)
  prefs.manual = true
  assert.equal(fadeFor(a, b, prefs, true, 2), 4)
  assert.equal(fadeFor(a, b, prefs, false, 1), 0)
  assert.equal(fadeFor(a, a, prefs, false, 0), 0)
})
