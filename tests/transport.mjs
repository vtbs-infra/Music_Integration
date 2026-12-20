import assert from 'node:assert/strict'
import test from 'node:test'
import { createTransport } from '../ui/transport.js'

function fixture(stream) {
  const events = []
  const audio = Object.assign(new EventTarget(), {
    currentTime: 0,
    duration: 180,
    paused: true,
    load() {
      this.currentTime = 0
      this.readyState = 0
      this.error = null
      this.ended = false
    },
    pause() {
      this.paused = true
    },
    play() {
      this.paused = false
      this.emit('playing')
      return Promise.resolve()
    },
    emit(e) {
      this.dispatchEvent(new Event(e))
    },
    getAttribute(k) {
      return this[k]
    },
    removeAttribute(k) {
      delete this[k]
    },
    metadata() {
      this.readyState = 1
      this.emit('loadedmetadata')
    },
    fail() {
      this.error = { code: 2 }
      this.emit('error')
    },
  })
  const player = createTransport(audio, {
    stream,
    update() {},
    progress() {},
    started() {
      events.push('started')
    },
    failed() {
      events.push('failed')
    },
    ended() {
      events.push('ended')
    },
  })
  return { player, audio, events }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))
test('seek only after metadata, preserve pause and ignore earlier stream results', async () => {
  let resolve
  const { player, audio, events } = fixture((t) =>
    t === 'old' ? new Promise((r) => (resolve = r)) : { url: t },
  )
  player.open('old', 40)
  await player.open('new', 88, false)
  resolve({ url: 'old' })
  await flush()
  assert.equal(audio.currentTime, 0)
  assert.equal(audio.src, 'new')
  audio.metadata()
  assert.equal(audio.currentTime, 88)
  assert(audio.paused)
  await player.resume()
  player.seek(150)
  audio.metadata()
  assert.equal(audio.currentTime, 150)
  audio.ended = true
  audio.emit('ended')
  assert.deepEqual(events, ['started', 'ended'])
  player.stop()
})
test('expired links retry at most once and preserve position', async () => {
  let n = 0
  const { player, audio, events } = fixture(() => ({ url: 'url' + ++n }))
  await player.open('song')
  audio.metadata()
  player.seek(28)
  audio.fail()
  await flush()
  assert.equal(n, 2)
  audio.metadata()
  assert.equal(audio.currentTime, 28)
  audio.fail()
  audio.fail()
  await flush()
  assert.equal(n, 2)
  assert.deepEqual(events, ['started', 'started', 'failed'])
  player.stop()
})
test('paused network error does not resume in the background', async () => {
  let n = 0
  const { player, audio } = fixture(() => ({ url: 'url' + ++n }))
  await player.open('song', 55)
  audio.metadata()
  player.pause()
  audio.fail()
  assert.equal(n, 1)
  await player.resume()
  audio.metadata()
  assert.equal(n, 2)
  assert.equal(audio.currentTime, 55)
  assert(!audio.paused)
  player.stop()
})
