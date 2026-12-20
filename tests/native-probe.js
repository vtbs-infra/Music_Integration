;(async () => {
  const d = document,
    $ = (s) => d.querySelector(s),
    audio = { paused: true, currentTime: 0, duration: 0, seeking: false, serial: 0 }
  let issue = ''
  const marks = []
  const wait = async (fn, msg, timeout = 14000) => {
    for (let i = 0; i < timeout / 100; i++) {
      if (fn()) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw Error(msg)
  }
  let message
  try {
    if ($('audio')) throw Error('web player present')
    const { core, event } = window.__TAURI__
    const mainWindow = window.__TAURI__.window.getCurrentWindow()
    const maximized = await mainWindow.isMaximized()
    if (
      !$('#maximize svg') ||
      !$('#closeWindow svg') ||
      !$('#minimize svg') ||
      !document.querySelector('header [data-tauri-drag-region]') ||
      $('#maximize').title !== (maximized ? '还原' : '最大化')
    )
      throw Error('window buttons missing')
    marks.push('integrated title bar')
    await event.listen('audio:state', ({ payload: p }) => {
      if (p.info?.url) issue = 'private URL in state'
      Object.assign(audio, {
        currentTime: p.time,
        duration: p.duration,
        paused: p.paused,
        seeking: p.loading,
        serial: p.serial,
        rate: p.rate,
        device: p.device,
        info: p.info,
      })
    })
    await event.listen('audio:error', ({ payload }) => (issue = payload.message))
    const devices = await core.invoke('audio_command', { action: 'devices', args: {} })
    marks.push(devices.length + ' audio devices')
    await wait(() => $('.songrow'), 'no chart / ' + $('#content').textContent.slice(-90))
    $('#volume').value = 0
    $('#volume').dispatchEvent(new Event('input'))
    await core.invoke('audio_command', { action: 'volume', args: { value: 0 } })
    if (getComputedStyle($('.hero')).backgroundImage === 'none') throw Error('missing UI')
    for (const s of ['ne', 'qq', 'kg']) {
      $('.tabs [data-s=' + s + ']').click()
      await wait(() => $('.songrow .' + s), 'missing chart ' + s)
      $('.songrow .artist').click()
      await wait(
        () => $('.heading p')?.textContent.includes('歌手') && $('.heading + .tracks .songrow'),
        'missing artist page ' + s,
      )
      $('#back').click()
      await wait(() => $('.hero') && $('.songrow .' + s), 'back from artist ' + s)
      const free = [...d.querySelectorAll('.songrow')].find((r) => !r.querySelector('em'))
      if (!free) throw Error('no free rows')
      const old = audio.serial
      free.querySelector('button.title').click()
      await wait(
        () =>
          old !== audio.serial &&
          !audio.paused &&
          audio.currentTime > 0.5 &&
          Number.isFinite(audio.duration),
        'playback failed ' + s + ' ' + $('#toast').textContent,
      )
      $('#play').click()
      await wait(() => audio.paused, 'pause ' + s)
      const seek = $('#seek'),
        quality = $('#quality')
      const before = audio.currentTime
      seek.value = 230
      seek.dispatchEvent(new Event('input'))
      await new Promise((r) => setTimeout(r, 300))
      if (Math.abs(audio.currentTime - before) > 0.4 || seek.value !== '230')
        throw Error('preview conflict ' + s)
      seek.dispatchEvent(new Event('change'))
      await wait(
        () => Math.abs(audio.currentTime - audio.duration * 0.23) < 0.8 && !audio.seeking,
        'seek failed ' + s,
      )
      const at = audio.currentTime,
        serial = audio.serial
      quality.value = quality.value === 'high' ? 'standard' : 'high'
      quality.dispatchEvent(new Event('change'))
      await wait(
        () =>
          serial !== audio.serial &&
          !$('#play').disabled &&
          Math.abs(audio.currentTime - at) < 0.8 &&
          !audio.seeking,
        'paused quality seek ' + s,
      )
      if (!audio.paused) throw Error('unexpected resume ' + s)
      $('#play').click()
      await wait(() => !audio.paused && audio.currentTime > at + 0.2, 'resume ' + s)
      const nextAt = audio.currentTime,
        last = audio.serial
      quality.value = quality.value === 'high' ? 'standard' : 'high'
      quality.dispatchEvent(new Event('change'))
      await wait(
        () =>
          !audio.paused &&
          audio.serial !== last &&
          audio.currentTime >= nextAt - 0.3 &&
          audio.currentTime < nextAt + 3 &&
          !audio.seeking,
        'playing quality seek ' + s,
      )
      $('#play').click()
      await wait(() => audio.paused, 'pause ' + s)
      marks.push(
        s +
          ' ' +
          d.querySelectorAll('.songrow').length +
          ' tracks, ' +
          Math.round(audio.duration) +
          's ' +
          audio.info.format +
          ' ' +
          audio.rate +
          'Hz, ' +
          d.querySelectorAll('.thumb img').length +
          ' covers',
      )
    }
    $('#report').click()
    await wait(() => $('#updateBox')?.textContent.includes('当前版本 v'), 'missing updater version')
    if ($('#user')) throw Error('unexpected header login button')
    $('aside [data-act="account"][data-s="ne"]').click()
    await wait(() => $('#qrcode img')?.naturalWidth > 30, 'invalid QR')
    $('[data-act=close]').click()
    $('#q').value = '晴天'
    $('#find').requestSubmit()
    await wait(
      () => $('.songrow .ne') && $('.songrow .qq') && $('.songrow .kg'),
      'missing search results',
    )
    $('#queue').click()
    await wait(() => $('#queueDrawer .qItem.current'), 'queue drawer did not open')
    if (d.querySelectorAll('#queueDrawer .qItem').length !== 3) throw Error('queue was overwritten')
    $('#queueDrawer [data-act=queue]').click()
    await wait(
      () => $('#queueDrawer').hidden && d.querySelectorAll('.songrow').length === 3,
      'full queue missing',
    )
    marks.push(
      'artist pages, back navigation, login UI, aggregate search, mixed queue, all 3 paused + playing quality changes',
    )
    const click = (sel) => $(sel).click()
    const command = (action, args = {}) => core.invoke('audio_command', { action, args })
    const other = devices.find((d) => !d.default)
    if (other) {
      const before = audio.currentTime
      await command('settings', {
        device: other.id,
        enabled: true,
        bands: [1, 2, 1, 0, 0, 0, -1, 1, 2, 0],
      })
      await wait(() => audio.device === other.id && !audio.seeking, 'native device switch')
      if (!audio.paused || Math.abs(audio.currentTime - before) > 0.2)
        throw Error('switch lost position')
      await command('settings', { device: '' })
      await wait(() => !audio.device && !audio.seeking, 'reselect default output')
      marks.push('switch to second output and back')
    }
    const library = await core.invoke('request', { source: 'local', action: 'media', args: {} })
    let preview
    await event.listen('audio:preview', ({ payload: p }) => (preview = p))
    await command('preview', { serial: 12345, track: library.songs[0] })
    await wait(() => preview?.serial === 12345, 'preview not finished', 7000)
    if (preview.message || !audio.paused) throw Error('failed local preview or unintended resume')
    marks.push('independent preview')
    click('aside [data-act=media]')
    await wait(() => $('.songrow .local'), 'local library missing')
    const localCover = $('.songrow .thumb img')
    if (!localCover || !localCover.src.startsWith('http://swlocal.localhost/cover/'))
      throw Error('no local cover identifier')
    localCover.loading = 'eager'
    await wait(() => localCover.naturalWidth === 16, 'missing local artwork')
    marks.push('embedded art via swlocal')
    click('[data-act=manage]')
    click('#pickAll')
    click('[data-act=toLocal]')
    click('[data-act=createFrom]')
    $('#listName').value = '临时曲目'
    click('[data-act=saveName]')
    await wait(() => $('h1')?.textContent === '临时曲目', 'batch copy failed')
    click('[data-act=manage]')
    click('.pickRow input')
    click('[data-act=removePicked]')
    click('[data-act=confirmRemovePicked]')
    await wait(() => !$('#panel').open && !$('#pickBar'), 'batch removal failed')
    const savedLists = await core.invoke('request', {
      source: 'local',
      action: 'load',
      args: { key: 'playlists' },
    })
    if (
      savedLists[0].songs.length !== library.songs.length - 1 ||
      savedLists[0].songs[0].id !== library.songs[1].id
    )
      throw Error('unexpected saved songs')
    click('aside [data-act=media]')
    await wait(() => $('.songrow .local') && $('[data-act=rescan]:enabled'), 'local library changed')
    marks.push('batch playlist save and remove')
    click('#effects')
    await wait(() => $('#outputDevice')?.options.length > 1, 'no devices')
    const choose = (sel, v) => {
      const el = $(sel)
      el.value = v
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    choose('#fade', '2')
    choose('#lufs', '-14')
    click('#panel [data-act=close]')
    let promoted = false
    await event.listen('audio:transition', () => (promoted = true))
    click('[data-act=all]')
    await wait(
      () => audio.info?.actual === 'local' && !audio.paused && audio.currentTime >= 0,
      'local play failed',
    )
    await wait(() => promoted, 'no crossfade', 7000)
    await wait(() => audio.currentTime > 1 && audio.currentTime < 3.6, 'no fade progress')
    await command('timer', { end: true })
    await wait(() => audio.paused, 'end timer failed', 5000)
    click('#play')
    await wait(() => !audio.paused && audio.currentTime < 2, 'resume after sleep failed')
    await command('timer', { until: Date.now() + 600 })
    await wait(() => audio.paused, 'deadline timer failed')
    marks.push('local playback, EQ pipeline, two-deck promotion, end timer, deadline')
    const fallback = [...d.querySelectorAll('.songrow button.title')].find((el) =>
      el.textContent.includes('zz-tagless'),
    )
    if (!fallback) throw Error('missing fallback track')
    const beforeFallback = audio.serial
    fallback.click()
    await wait(
      () => audio.serial !== beforeFallback && !audio.paused && audio.currentTime > 0,
      'fallback track did not play',
    )
    click('#song')
    await wait(() => $('#lyrics')?.textContent === '暂无歌词', 'unexpected fallback lyric error')
    click('#play')
    await wait(() => audio.paused, 'fallback track did not pause')
    marks.push('tagless local playback and empty lyric view')
    let overlay = null,
      ready = false
    await event.listen('lyrics:status', ({ payload: p }) => {
      overlay = p
      ready ||= p.ready
    })
    const control = (action) => core.invoke('overlay', { action, data: null })
    // Both requests arrive before the first window can report its state.
    await Promise.all([control('show'), control('show')])
    await wait(
      () => ready && overlay.show && $('#desktopLyric').classList.contains('on'),
      'lyrics webview missing',
    )
    await control('lock')
    await wait(() => overlay?.locked, 'lyrics lock failed')
    ready = false
    await control('ready')
    await wait(() => ready && overlay.show && overlay.locked, 'late ready unlocked lyrics')
    click('#desktopLyric')
    await wait(() => overlay?.show && !overlay.locked, 'lyrics unlock failed')
    await control('hide')
    await wait(() => !overlay.show, 'lyrics close failed')
    ready = false
    await control('unlock')
    await control('ready')
    await wait(
      () => ready && !overlay.show && !overlay.locked && !$('#desktopLyric').classList.contains('on'),
      'hidden lyrics reopened',
    )
    click('#desktopLyric')
    await wait(() => overlay.show && !overlay.locked, 'lyrics reopen failed')
    await control('hide')
    await wait(() => !overlay.show, 'reopened lyrics did not hide')
    marks.push('concurrent lyrics creation, lock, unlock, hide, late ready, reopen')
    // Keep the external release check after the local playlist and desktop checks.
    $('#report').click()
    await wait(() => $('#updateBox')?.textContent.includes('当前版本 v'), 'missing updater version')
    $('#updateBox [data-act=updateCheck]').click()
    await wait(() => !$('#updateBox [data-act=updateCheck]')?.disabled, 'update check timeout', 25000)
    const state = $('#updateBox [role=status]').textContent.trim()
    if ($('#updateBox .updateError')) throw Error('update: ' + $('#updateBox .updateError').textContent)
    if (!/暂未发布|最新稳定版|发现新版本/.test(state)) throw Error('unexpected updater status')
    marks.push('native update check: ' + state)
    if (issue) throw Error(issue)
    message = 'PASS'
  } catch (e) {
    message =
      'FAIL ' +
      String(e.message || e).slice(0, 135) +
      ' ' +
      issue +
      ' ' +
      ($('#failure')?.textContent || '').slice(0, 120)
  }
  await window.__TAURI__.core.invoke('finish_probe', { message: message + ' ' + marks.join(' | ') })
})()
