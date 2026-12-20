// Transport owns the active request and filters late events after a seek,
// queue change or retry. Only the native player handles media URLs.
export function createTransport(
  bridge,
  { quality, update, progress, started, failed, ended, transition, notice },
) {
  let counter = 0,
    serial = 0,
    track = null,
    prepared = null,
    advance = false,
    reported = false
  const initial = () => ({
    time: 0,
    duration: 0,
    played: 0,
    paused: true,
    loading: false,
    info: null,
    broken: false,
  })
  const api = Object.assign(initial(), {
    open(t, time = 0, play = true, options = {}) {
      serial = ++counter
      track = t
      reported = false
      prepared = null
      advance = !!options.advance
      Object.assign(api, initial(), { time, duration: t.ms / 1000, paused: !play, loading: true })
      send('open', { track: t, quality: quality(), time, play, fade: options.fade || 0 })
      update()
    },
    stop() {
      ++counter
      serial = counter
      track = prepared = null
      Object.assign(api, initial())
      send('stop')
      update()
    },
    seek(time) {
      if (!track) return
      api.time = Math.max(0, Math.min(time, api.duration ? Math.max(0, api.duration - 0.05) : time))
      prepared = null
      api.loading = true
      api.broken = false
      send('seek', { time: api.time })
      update()
    },
    resume(options = {}) {
      if (!track) return
      advance = !!options.advance
      api.paused = false
      send('resume')
      update()
    },
    pause() {
      advance = false
      api.paused = true
      send('pause')
      update()
    },
    preload(t, fade) {
      if (!track || prepared || !fade) return
      prepared = { track: t, next: ++counter }
      send('preload', { track: t, quality: quality(), next: prepared.next, fade })
    },
    cancelPreload() {
      if (!prepared) return
      prepared = null
      send('cancelPreload')
    },
    getPrepared() {
      return prepared?.track
    },
  })
  const handlers = {
    state(p) {
      if (api.broken) return
      const changed = api.loading !== p.loading || api.paused !== p.paused || !!api.info !== !!p.info
      Object.assign(api, {
        time: p.time,
        duration: p.duration,
        played: p.played,
        paused: p.paused,
        loading: p.loading,
        info: p.info,
      })
      if (!reported && p.info && !p.paused && p.played > 0) {
        reported = true
        started(track, p.info)
      }
      if (changed) update()
      else progress()
    },
    error(e) {
      if (api.broken) return
      const skip = advance && !api.paused && !e.restart
      if (e.restart) api.time = 0
      prepared = null
      api.loading = false
      api.broken = true
      api.paused = true
      update()
      failed(e.message, skip, e.restart === true)
    },
    ended() {
      prepared = null
      api.paused = true
      api.loading = false
      ended()
    },
    transition(e) {
      if (!prepared || prepared.next !== e.next) return
      serial = e.next
      track = prepared.track
      reported = false
      prepared = null
      advance = true
      Object.assign(api, initial(), { loading: true, paused: false, duration: track.ms / 1000 })
      transition(track)
      update()
    },
  }
  api.ready = Promise.all(
    Object.entries(handlers).map(([name, fn]) =>
      bridge.listen('audio:' + name, ({ payload: p }) => {
        if (track && p.serial === serial) fn(p)
      }),
    ),
  )
  let pending = Promise.resolve()
  function send(action, args = {}) {
    const id = serial
    pending = pending
      .then(() => api.ready)
      .then(() => bridge.command(action, { ...args, serial: id }))
      .catch((error) => {
        if (id !== serial) return
        if (track && !['preload', 'cancelPreload'].includes(action))
          handlers.error({ message: String(error) })
        else notice(String(error))
      })
  }
  return api
}
