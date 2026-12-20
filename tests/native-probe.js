;(async () => {
  const d = document,
    $ = (s) => d.querySelector(s),
    audio = $('audio')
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
    audio.muted = true
    await wait(() => $('.songrow'), 'no chart / ' + $('#content').textContent.slice(-90))
    if (getComputedStyle($('.hero')).backgroundImage === 'none') throw Error('missing UI')
    for (const s of ['ne', 'qq', 'kg']) {
      $('.tabs [data-s=' + s + ']').click()
      await wait(() => $('.songrow .' + s), 'missing chart ' + s)
      const free = [...d.querySelectorAll('.songrow')].find((r) => !r.querySelector('em'))
      if (!free) throw Error('no free rows')
      free.querySelector('button.title').click()
      await wait(
        () => !audio.paused && audio.currentTime > 0.5 && Number.isFinite(audio.duration),
        'playback failed ' + s + ' ' + $('#toast').textContent,
      )
      audio.pause()
      marks.push(
        s +
          ' ' +
          d.querySelectorAll('.songrow').length +
          ' tracks, ' +
          Math.round(audio.duration) +
          's audio, ' +
          d.querySelectorAll('.thumb img').length +
          ' covers',
      )
    }
    if ($('#user').getClientRects().length) throw Error('unexpected header login button')
    $('aside [data-act="account"][data-s="ne"]').click()
    await wait(() => $('#qrcode img')?.naturalWidth > 30, 'invalid QR')
    $('[data-act=close]').click()
    $('#q').value = '晴天'
    $('#find').requestSubmit()
    await wait(
      () => $('.songrow .ne') && $('.songrow .qq') && $('.songrow .kg'),
      'missing search results',
    )
    marks.push('login UI, aggregate search')
    message = 'PASS'
  } catch (e) {
    message = 'FAIL ' + e.message.slice(0, 135)
  }
  await window.__TAURI__.core.invoke('finish_probe', { message: message + ' ' + marks.join(' | ') })
})()
