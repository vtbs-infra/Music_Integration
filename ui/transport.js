// A source change owns its callbacks and its single retry. Stale promises cannot
// seek, skip or resume the next track, even when both tracks have the same URL.
export function createTransport(audio, { stream, update, started, failed, ended, progress }) {
  let serial = 0,
    pending = null,
    timer,
    position = 0,
    wantsPlay = false,
    loading = false
  let info = null,
    failedOnce = false,
    active = null,
    broken = false,
    ready = false
  const current = () => (ready && Number.isFinite(audio.currentTime) ? audio.currentTime : position)
  const total = () =>
    ready && Number.isFinite(audio.duration) ? audio.duration : (active?.ms || 0) / 1000
  function pause() {
    wantsPlay = false
    if (ready) {
      clearTimeout(timer)
      loading = false
    }
    audio.pause()
    update()
  }
  function watch(id) {
    clearTimeout(timer)
    timer = setTimeout(() => failure(id, '等待音频超时', true), 22000)
  }
  function reset() {
    serial++
    clearTimeout(timer)
    pending?.abort()
    pending = null
    ready = loading = broken = wantsPlay = false
    position = 0
    active = info = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  function failure(id, reason, recoverable) {
    if (id !== serial || broken) return
    clearTimeout(timer)
    if (!audio.error || audio.currentTime > 0) position = current()
    if (recoverable && !failedOnce) {
      if (wantsPlay || loading) return open(active, position, wantsPlay, true)
      // A suspended resource can fail while paused. Resolve it on demand.
      broken = true
      ready = false
      update()
      return
    }
    const skip = wantsPlay
    broken = true
    loading = wantsPlay = ready = false
    pending?.abort()
    audio.pause()
    update()
    failed(reason, skip)
  }
  async function play(id) {
    if (id !== serial || !ready) return
    wantsPlay = true
    watch(id)
    try {
      await audio.play()
      if (id === serial) update()
    } catch (e) {
      if (id !== serial || !wantsPlay || e.name === 'AbortError') return
      if (e.name === 'NotAllowedError') {
        clearTimeout(timer)
        wantsPlay = false
        loading = false
        update()
        return
      }
      failure(id, '音频加载失败，请重试或切换音质', true)
    }
  }
  async function open(track, at = 0, autoplay = true, retry = false) {
    reset()
    const id = serial
    active = track
    failedOnce = retry
    loading = true
    wantsPlay = autoplay
    position = Number.isFinite(at) ? Math.max(0, at) : 0
    update()
    try {
      const result = await stream(track)
      if (id !== serial) return
      info = result
      pending = new AbortController()
      const listen = (event, fn) =>
        audio.addEventListener(
          event,
          () => {
            if (id === serial && audio.getAttribute('src') === result.url) fn()
          },
          { signal: pending.signal },
        )
      listen('error', () => {
        if (audio.error) failure(id, '音频加载或解码失败，请检查网络或切换音质', true)
      })
      listen('loadedmetadata', () => {
        if (ready || audio.readyState < 1) return
        ready = true
        if (position > 0) audio.currentTime = Math.min(position, Math.max(0, total() - 0.1))
        if (wantsPlay) play(id)
        else {
          clearTimeout(timer)
          loading = false
          update()
        }
      })
      listen('playing', () => {
        if (!ready || audio.paused) return
        clearTimeout(timer)
        loading = false
        update()
        started(track, info)
      })
      listen('waiting', () => {
        if (ready && wantsPlay) watch(id)
      })
      listen('pause', () => {
        if (ready && !loading && audio.paused && !audio.ended && !audio.error) {
          wantsPlay = false
          clearTimeout(timer)
          update()
        }
      })
      listen('timeupdate', () => {
        if (ready && !audio.error) {
          position = current()
          progress()
        }
      })
      listen('ended', () => {
        if (!ready || !audio.ended || broken) return
        wantsPlay = false
        ended()
      })
      watch(id)
      audio.src = result.url
      audio.load()
    } catch (e) {
      failure(id, typeof e === 'string' ? e : '无法获取音频，请检查网络或账号权益', false)
    }
  }
  return {
    get time() {
      return current()
    },
    get duration() {
      return total()
    },
    get info() {
      return info
    },
    get loading() {
      return loading
    },
    get broken() {
      return broken
    },
    get paused() {
      return !wantsPlay
    },
    open,
    pause,
    stop() {
      reset()
      update()
    },
    resume() {
      if (!active || loading) return
      if (broken || !ready) return open(active, position)
      if (audio.ended) audio.currentTime = 0
      return play(serial)
    },
    seek(value) {
      if (!active || !Number.isFinite(value)) return
      position = Math.max(0, Math.min(total(), value))
      if (ready) audio.currentTime = position
      progress()
    },
  }
}
