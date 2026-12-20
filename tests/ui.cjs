const { chromium } = require('playwright')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')
const out = join(__dirname, '..', '.checks')
mkdirSync(out, { recursive: true })
async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1176, height: 790 } })
    page.setDefaultTimeout(6000)
    const errs = []
    page.on('pageerror', (e) => {
      console.error(e)
      errs.push(e.message)
    })
    await page.route('**/*', (route) => {
      let url = new URL(route.request().url())
      if (url.hostname !== 'app.test') return route.abort()
      return route.fulfill({ path: join(__dirname, '..', 'ui', url.pathname) })
    })
    await page.addInitScript(() => {
      const track = (source, id) => ({
        source,
        id: String(id),
        title: ['晴天', '夜曲', '简单爱', '明天，你好', 'A <test>', '夏夜晚风', '星晴'][id % 7],
        artist: '歌手 ' + (id + 1),
        singer: id === 0 ? (source === 'qq' ? 'abc123' : '45') : '',
        collection: id === 0 ? '123' : '',
        album: '测试专辑',
        ms: 245000,
        vip: id % 2 === 1,
        cover: '',
      })
      const snap = () => ({
        revision: 'rev-' + (window.revision || 0),
        songs: JSON.parse(localStorage.list),
        time: Math.round(Date.now() / 1000),
        plus: 1,
        minus: 0,
      })
      const account = { nickname: '测试用户', uid: '98765' }
      const directory = () => ({
        lists: [
          { id: '11', name: '我的测试歌单', count: snap().songs.length, editable: true },
          { id: '12', name: '订阅歌单', count: 3, editable: false },
        ],
      })
      window.calls = []
      const events = {}
      const player = (window.player = { volume: 0.6, paused: true, currentTime: 0, duration: 245 })
      const send = (window.send = (event, payload) => events[event]?.forEach((fn) => fn({ payload })))
      player.tick = () =>
        send('audio:state', {
          ...player,
          time: player.currentTime,
          loading: false,
          played: player.played || 0.1,
          info: { format: 'mp3', actual: 'standard' },
        })
      const media = () => ({
        songs: [{ ...track('local', 0), id: '0123456789abcdef', format: 'FLAC', kbps: 915 }],
        folders: [{ id: 'fedcba9876543210', name: '我的音乐' }],
      })
      if (!localStorage.fixture) {
        localStorage.favorites = JSON.stringify([track('ne', 6)])
        localStorage.volume = '3.7'
        localStorage.fixture = '1'
      }
      let maximized = false
      window.__TAURI__ = {
        window: {
          getCurrentWindow: () => ({
            isMaximized: async () => maximized,
            toggleMaximize: async () => {
              maximized = !maximized
            },
            minimize: async () => window.calls.push('minimize'),
            close: async () => window.calls.push('closeWindow'),
          }),
        },
        event: {
          listen: async (event, fn) => {
            ;(events[event] ??= []).push(fn)
          },
        },
        core: {
          Channel: class {},
          invoke: async (cmd, { source: s, action, args, version, progress, data, route } = {}) => {
            if (cmd === 'finish_exit') {
              window.finishedExit = {
                time: JSON.parse(localStorage['db-position']).time,
                band: JSON.parse(localStorage['db-audioPrefs']).bands[2],
              }
              return
            }
            if (cmd === 'overlay') {
              if (action === 'state') window.line = data
              else send('lyrics:status', { show: action !== 'hide', locked: action === 'lock' })
              return
            }
            if (cmd === 'choose_folder') return window.cancelFolder ? null : media()
            if (cmd === 'audio_command') {
              window.calls.push('native:' + action)
              switch (action) {
                case 'timer':
                  window.timer = args
                  send('audio:timer', args)
                  return
                case 'devices':
                  return [{ name: 'USB 音频', id: 'USB' }]
                case 'settings':
                  window.prefs = structuredClone(args)
                  return
                case 'volume':
                  player.volume = args.value
                  return
                case 'preview':
                  window.calls.push('stream')
                  return
                case 'open': {
                  Object.assign(player, {
                    currentTime: args.time,
                    serial: args.serial,
                    paused: !args.play,
                    played: 0,
                  })
                  const member = args.track.vip && !localStorage.login
                  if (!member) window.calls.push('stream')
                  if (member || window.unavailable || window.blocked?.includes(args.track.id)) {
                    player.paused = true
                    send('audio:error', {
                      serial: args.serial,
                      message: member ? '请先登录' : '暂时没有版权',
                    })
                    return
                  }
                  break
                }
                case 'seek':
                  player.currentTime = args.time
                  break
                case 'stop':
                  player.paused = true
                  player.currentTime = 0
                  return
                case 'pause':
                  player.paused = true
                  break
                case 'resume':
                  player.paused = false
                  break
                default:
                  return
              }
              player.tick()
              return
            }
            if (cmd === 'update') {
              window.calls.push('update:' + action)
              window.updateRoute = route
              if (action === 'info') return '0.1.0'
              if (action === 'check') {
                if (window.response === 'error') throw '更新清单格式或签名无效，已停止更新'
                return {
                  status: window.response || 'unpublished',
                  version: window.nextVersion || '0.2.0',
                  bytes: 16777216,
                  notes: '优化大歌单同步与播放 <test>',
                }
              }
              if (version !== (window.nextVersion || '0.2.0')) throw Error('version mismatch')
              if (action === 'download') {
                progress.onmessage(45)
                if (window.holdDownload)
                  await new Promise((_, reject) => {
                    window.cancelDownload = reject
                  })
                progress.onmessage(100)
                return
              }
              if (action === 'cancel') return window.cancelDownload('已取消下载')
              if (action === 'install') {
                window.savedBeforeInstall = window.player.paused && !!localStorage['db-position']
                throw '未能启动新版程序，已恢复原版本'
              }
              throw Error('bad update action')
            }
            window.calls.push(action)
            switch (action) {
              case 'load':
                return JSON.parse(localStorage.getItem('db-' + args.key) || 'null')
              case 'save':
                if (window.failSave === args.key) throw '保存失败'
                if (window.delayWrites) await new Promise((r) => setTimeout(r, 40))
                localStorage.setItem('db-' + args.key, JSON.stringify(args.value))
                return
              case 'stream':
                throw Error('unexpected frontend URL request')
              case 'media':
                return media()
              case 'rescan':
                return { ...media(), scan: { unavailable: 1, skipped: 3, fallback: 2 } }
              case 'forget_folder':
                return { songs: [], folders: [] }
              case 'search_typed':
                return {
                  items: [
                    { ...track(s, 0), name: '分享歌单', creator: '歌单作者', snippet: '歌词片段' },
                  ],
                  more: false,
                }
              case 'public_playlist':
                return { name: '分享歌单', creator: '歌单作者', songs: [track(s, 4)] }
              case 'link':
                if (args.follow && window.delayLink)
                  await new Promise((r) => {
                    window.finishLink = r
                  })
                return { s: 'ne', kind: 'playlist', id: '22' }
              case 'charts':
                return [{ id: 1, name: '测试榜单' }]
              case 'suggest':
                return []
              case 'lyrics':
                return { lrc: '[00:00.00]原文\n[00:15.00]下一句', trans: '[00:00.10]译文' }
              case 'collection':
                if (args.id !== (s === 'qq' ? 'abc123' : '45')) throw Error('invalid artist')
                if (args.page === 2 && !window.retried) {
                  window.retried = true
                  throw '加载下一页超时'
                }
                return { songs: [track(s, args.page - 1)], more: args.page === 1 }
              case 'account':
                if (s === 'qq' && localStorage.qqFixture)
                  return { account: { uid: '123', nickname: 'QQ 账号' }, directory: { lists: [] } }
                return s === 'ne' && localStorage.login ? { account, directory: directory() } : null
              case 'start':
                return {
                  nonce: 'abc',
                  image:
                    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAA1BMVEUAAACnej3aAAAACklEQVR4AWNgAAAAAgABc3UBGAAAAABJRU5ErkJggg==',
                }
              case 'poll':
                localStorage.login = 1
                localStorage.list = JSON.stringify([track(s, 0), track(s, 1)])
                return { status: 'success', account }
              case 'cancel':
                return
              case 'logout':
                delete localStorage.login
                return
              case 'chart':
                return Array.from({ length: 20 }, (_, i) => track(s, i))
              case 'search':
                if (args.q === '多页')
                  return Array.from({ length: 30 }, (_, i) => track(s, i + 30 * (args.page - 1)))
                if (args.page === 2) return [track(s, 6)]
                if (args.q === '延迟') await new Promise((r) => setTimeout(r, 400))
                return [track(s, 3), track(s, 4)]
              case 'directory':
                if (s === 'qq')
                  return { lists: [{ id: 'qq1', name: '跨平台来源', count: 50, editable: false }] }
                return directory()
              case 'cached':
                return null
              case 'pull':
                if (s === 'qq') {
                  if (window.pullFailure) throw '未能读取云端歌单'
                  return {
                    ...snap(),
                    songs: [track('qq', 3), track('qq', 4)],
                    missing: 1,
                    plus: 0,
                    minus: 0,
                  }
                }
                return snap()
              case 'apply': {
                if (s !== 'ne' || args.edit.uid !== account.uid || args.id !== '11')
                  throw Error('invalid account or playlist')
                let list = snap().songs
                const { song, add } = args.edit
                if (args.edit.revision !== snap().revision) throw '无效的歌单版本'
                if (window.holdEdit)
                  await new Promise((resolve) => {
                    window.releaseEdit = resolve
                  })
                if (window.conflict || window.failSong === song)
                  throw '云端歌单已变更，已暂停移除。请刷新并重新确认'
                if (add) list.push(track(s, Number(song)))
                else list = list.filter((t) => t.id !== song)
                window.revision = (window.revision || 0) + 1
                localStorage.list = JSON.stringify(list)
                return { changed: true, snapshot: snap() }
              }
              default:
                throw Error('unhandled ' + action)
            }
          },
        },
      }
    })
    await page.goto('https://app.test/index.html')
    const click = (sel) => page.locator(sel).first().click()
    const button = (action) => click('[data-act="' + action + '"]')
    const wait = (sel) => page.waitForSelector(sel)
    const ss = (name) => page.screenshot({ path: join(out, name + '.png') })
    const calls = (action) =>
      page.evaluate((name) => window.calls.filter((c) => c === name).length, action)
    const assertSingleToolbar = async () => {
      assert.equal(await page.locator('.strip').count(), 1)
      assert(
        await page.evaluate(() => {
          const main = document.querySelector('main')
          const tops = Array.from(document.querySelectorAll('.libraryTools .btn'), (b) => b.offsetTop)
          return main.clientWidth === main.scrollWidth && new Set(tops).size === 1
        }),
      )
    }
    await wait('.songrow')
    assert.equal(await page.locator('header #user').isVisible(), false)
    assert.equal(await page.locator('header #refresh').isVisible(), true)
    assert.equal(await page.locator('aside [data-act="account"]').count(), 3)
    assert.equal(await page.locator('.hero [data-act="login"]').isVisible(), true)
    assert.equal(await page.locator('header [data-tauri-drag-region]').count(), 1)
    assert.equal(
      await page.locator('header button[data-tauri-drag-region], #find[data-tauri-drag-region]').count(),
      0,
    )
    await click('#maximize')
    assert.equal(await page.getAttribute('#maximize', 'title'), '还原')
    await click('#maximize')
    assert.equal(await page.getAttribute('#maximize', 'title'), '最大化')
    await click('#minimize')
    await click('#closeWindow')
    assert.equal(await calls('minimize'), 1)
    assert.equal(await calls('closeWindow'), 1)
    await ss('wide')
    await page.setViewportSize({ width: 850, height: 610 })
    await ss('compact')
    assert(
      await page.evaluate(
        () => document.querySelector('main').scrollWidth === document.querySelector('main').clientWidth,
      ),
    )
    assert.equal(await page.evaluate(() => window.player.volume), 1)
    assert.equal(await page.evaluate(() => localStorage.favorites), undefined)
    for (const s of ['kg', 'qq']) {
      await click('.tabs [data-s=' + s + ']')
      await wait('.songrow .' + s)
      const before = await calls('suggest')
      await click('.songrow[data-i="0"] .artist')
      await wait('.heading + .tracks')
      assert.match(await page.locator('.heading p').innerText(), /歌手/)
      if (s === 'kg') {
        await button('collectionMore')
        await wait('.notice [data-act=collectionMore]')
        assert.match(await page.locator('.notice').innerText(), /加载下一页超时/)
        assert.equal(await page.locator('.songrow').count(), 1)
        assert.equal(await page.locator('[data-act=collectionMore]').count(), 1)
        await button('collectionMore')
        await wait('.songrow[data-i="1"]')
        assert.equal(await page.locator('.songrow').count(), 2)
        assert.equal(await page.locator('[data-act=collectionMore]').count(), 0)
      }
      assert.equal(await calls('suggest'), before)
      await click('#back')
      await wait('.hero')
      await click('.songrow[data-i="1"] .artist')
      await wait('[data-act=nextSearch]')
      assert.equal(await page.locator('.heading h1').innerText(), '歌手 2')
      assert.equal(await calls('suggest'), before + (s === 'qq' ? 1 : 0))
      await page.keyboard.press('Alt+ArrowLeft')
      await wait('.hero')
      assert.equal(await calls('suggest'), before + (s === 'qq' ? 1 : 0))
      await click('.songrow[data-i="1"] [data-act=menu]')
      await button('album')
      await wait('[data-act=nextSearch]')
      assert.equal(await page.locator('.heading h1').innerText(), '测试专辑')
      await click('#back')
      await wait('.hero')
      assert.equal(await calls('suggest'), before + (s === 'qq' ? 2 : 0))
    }
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText() {
            throw Error('denied')
          },
        },
      }),
    )
    await button('menu')
    await button('copy')
    await wait('#panel #toast.visible')
    assert.match(await page.locator('#toast').innerText(), /无法写入剪贴板/)
    await button('close')
    await page.fill('#q', '多页')
    await page.press('#q', 'Enter')
    for (const n of [90, 180]) {
      await page.waitForFunction((n) => document.querySelectorAll('.songrow').length === n, n)
      assert.equal(await page.locator('[data-act=more]').count(), 0)
      assert.equal(await page.locator('[data-act=nextSearch]').count(), 1)
      if (n === 90) await button('nextSearch')
    }
    await button('home')
    await wait('.songrow .ne')
    await button('favorite')
    await button('favorites')
    assert.equal(await page.locator('.songrow').count(), 2)
    await click('aside [data-act="account"][data-s="ne"]')
    await wait('#qrcode img')
    await button('close')
    await button('home')
    await click('.hero [data-act="login"]')
    await wait('.card')
    assert.match(await page.locator('aside [data-s=ne]').innerText(), /测试用户/)
    await button('list')
    await wait('.songrow')
    await assertSingleToolbar()
    await ss('playlist')
    await button('findForList')
    await page.fill('#q', '晴天')
    await page.press('#q', 'Enter')
    await wait('.songrow')
    assert.equal(await page.locator('.songrow').count(), 2)
    await click('.tabs [data-s=qq]')
    assert.match(await page.locator('.notice').innerText(), /正在添加到《我的测试歌单》/)
    await button('add')
    await page.fill('#keywords', '延迟')
    await page.press('#keywords', 'Enter')
    await button('close')
    await button('add')
    await button('candidate')
    await wait('[data-act="confirm"]')
    assert.match(await page.locator('#panel').innerText(), /我的测试歌单/)
    assert.equal(await page.evaluate(() => window.calls.includes('apply')), false)
    await button('confirm')
    await wait('.songrow:nth-child(4)')
    await page.evaluate(() => {
      window.conflict = true
    })
    await button('remove')
    await button('confirm')
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('暂停移除'))
    assert.equal(await page.locator('.songrow').count(), 3)
    await page.evaluate(() => {
      window.conflict = false
    })
    await button('remove')
    await button('confirm')
    await page.waitForFunction(() => document.querySelectorAll('.songrow').length === 2)
    await page.reload()
    await wait('.songrow')
    await button('status')
    await wait('.event')
    await ss('results')
    assert((await page.locator('#content').textContent()).includes('会话恢复'))
    await page.fill('#q', '夜曲')
    await page.press('#q', 'Enter')
    await wait('.songrow:nth-child(7)')
    assert.equal(await page.locator('.songrow').count(), 6)
    await click('.songrow:nth-child(3) [data-act=add]')
    await button('candidate')
    await button('chooseList')
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('已经在'))
    assert.equal(await page.locator('[data-act=confirm]').count(), 0)
    await click('.songrow:nth-child(3) [data-act=add]')
    await page.locator('[data-act=candidate]').nth(1).click()
    await button('chooseList')
    await button('confirm')
    await wait('.songrow:nth-child(4)')
    await click('aside [data-s=ne]')
    await button('logout')
    await wait('.hero')
    assert.equal(await page.locator('header #user').isVisible(), false)
    await button('all')
    await page.waitForFunction(() => !window.player.paused)
    await page.focus('#volume')
    await page.keyboard.press('Space')
    await page.focus('#seek')
    await page.keyboard.press('Space')
    assert.equal(await page.evaluate(() => window.player.paused), false)
    await page.keyboard.press('Space')
    await page.locator('#seek').blur()
    assert.equal(await page.evaluate(() => window.player.paused), true)
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.evaluate(() => window.player.currentTime), 5)
    await page.selectOption('#quality', 'master')
    await page.waitForFunction(() => !document.querySelector('#play').disabled)
    assert.equal(await page.evaluate(() => window.player.currentTime), 5)
    assert.equal(await page.evaluate(() => window.player.paused), true)
    await button('next')
    await page.waitForFunction(() => document.querySelector('.current')?.dataset.i === '2')
    await wait('#failure')
    await page.waitForFunction(() => !document.querySelector('#play').disabled)
    await button('prev')
    await wait('#failure')
    assert.equal(await page.locator('.current').getAttribute('data-i'), '1')
    assert.match(await page.locator('#failure').innerText(), /已暂停/)
    await click('.songrow[data-i="3"] .title')
    await wait('#failure')
    assert.equal(await page.locator('.current').getAttribute('data-i'), '3')
    assert.match(await page.locator('#failure').innerText(), /已暂停/)
    await button('alternate')
    await wait('[data-act=candidate]')
    await button('close')
    await button('dismiss')
    await click('.tabs [data-s=qq]')
    await button('start')
    await button('addQueue')
    await button('queue')
    assert.equal(await page.locator('.songrow').count(), 21)
    assert.equal(await page.locator('.current').count(), 1)
    await click('.current [data-act=removeQueue]')
    assert.equal(await page.locator('.current').count(), 1)
    assert.equal(await page.locator('.songrow').count(), 20)
    await button('mode')
    await page.waitForFunction(() => !document.querySelector('#play').disabled && !window.player.paused)
    const streams = await calls('stream')
    await page.evaluate(() => {
      const a = window.player
      a.currentTime = a.duration
      a.paused = true
      window.send('audio:ended', { serial: a.serial })
    })
    assert.equal(await calls('stream'), streams)
    assert(await page.evaluate(() => window.player.currentTime === 0 && !window.player.paused))
    await button('mode')
    await page.waitForFunction(() => !document.querySelector('#play').disabled)
    await click('.songrow:nth-child(6) .title')
    await page.waitForFunction(() => !document.querySelector('#play').disabled)
    await button('prev')
    assert.equal(await page.locator('.current').getAttribute('data-i'), '0')
    await click('#song')
    await wait('#lyrics button')
    assert.equal(await page.locator('#lyrics small').innerText(), '译文')
    const lyricCalls = await calls('lyrics')
    await page.waitForFunction(() => !document.querySelector('#play').disabled && !window.player.paused)
    assert.deepEqual(
      await page.evaluate(() => {
        const lyrics = document.querySelector('#lyrics')
        let scrolls = 0
        lyrics.scrollTo = () => scrolls++
        lyrics.dispatchEvent(new WheelEvent('wheel'))
        const a = window.player
        a.currentTime = 17
        a.tick()
        return [scrolls, lyrics.querySelector('.sung')?.textContent]
      }),
      [0, '下一句'],
    )
    await click('#song')
    await wait('[data-act=clearQueue]')
    assert.equal(await calls('lyrics'), lyricCalls)
    await button('recent')
    await wait('.libraryTools [data-act=clearHistory]')
    await assertSingleToolbar()
    await button('status')
    assert.equal(await page.inputValue('#proxy'), 'direct')
    await page.selectOption('#proxy', 'system')
    await page.waitForFunction(() => JSON.parse(localStorage['db-proxy']) === 'system')
    await page.selectOption('#theme', 'dark')
    await page.check('#tray')
    await click('aside [data-act=queue]')
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'))
    await ss('dark-queue')
    await page.reload()
    await wait('.songrow')
    await button('status')
    assert.equal(await page.inputValue('#proxy'), 'system')
    await button('queue')
    assert.equal(await page.locator('.songrow').count(), 20)
    assert.equal(await page.locator('.current').count(), 1)
    assert.equal(await page.locator('#mode').getAttribute('title'), '随机播放')
    await button('toLocal')
    await button('createFrom')
    await page.fill('#listName', '跨平台歌单')
    await button('saveName')
    await wait('#filter')
    await page.check('#free')
    assert.equal(await page.locator('.songrow').count(), 10)
    await page.fill('#filter', '夜曲')
    assert.equal(await page.locator('.songrow').count(), 1)
    await page.fill('#filter', '')
    await page.uncheck('#free')
    await button('export')
    const file = page.waitForEvent('download')
    await button('m3u')
    const path = await (await file).path()
    assert.match(await page.locator('#toast').innerText(), /已开始导出.*m3u/)
    await click('aside [data-act=library]')
    await page.setInputFiles('#importFile', path)
    await wait('#listName')
    await button('saveName')
    await wait('.songrow')
    assert.equal(await page.locator('.songrow').count(), 20)
    await button('queue')
    await button('clearQueue')
    await button('home')
    // Four failures, then successful playback in two short ranges separated by a seek.
    await page.evaluate(() => {
      window.blocked = ['0', '2']
    })
    await button('all')
    await page.waitForFunction(
      () => document.querySelector('.current')?.dataset.i === '4' && !window.player.paused,
    )
    await page.evaluate(() => {
      const a = window.player
      a.played = 2.4
      a.currentTime = 11.5
      a.tick()
      window.blocked.push('4')
      window.send('audio:error', { serial: a.serial, message: '音频流已过期' })
    })
    await page.waitForFunction(
      () => document.querySelector('.current')?.dataset.i === '6' && !window.player.paused,
    )
    await page.evaluate(() => {
      window.unavailable = true
      window.calls = []
    })
    await button('all')
    await page.waitForFunction(() => document.querySelector('#failure').innerText.includes('已暂停'))
    assert.equal(await page.evaluate(() => window.calls.filter((c) => c === 'stream').length), 3)
    await ss('dark-failure')
    await button('dismiss')
    await page.fill('#q', '晴天')
    await page.press('#q', 'Enter')
    await wait('.songrow:nth-child(7)')
    await button('nextSearch')
    await wait('.songrow:nth-child(10)')
    assert.equal(await page.locator('.songrow').count(), 9)
    await page.evaluate(() => {
      localStorage.login = '1'
      localStorage.list = '[]'
      localStorage.qqFixture = '1'
    })
    await page.reload()
    await wait('.songrow')
    await click('aside [data-act=library]')
    await click('.tabs [data-s=qq]')
    await page.evaluate(() => {
      window.pullFailure = true
    })
    await button('list')
    await wait('.empty')
    assert.match(await page.locator('#content').innerText(), /重新加载/)
    assert.doesNotMatch(await page.locator('#content').innerText(), /歌单是空的/)
    await page.evaluate(() => {
      window.pullFailure = false
    })
    await click('#refresh')
    await wait('.songrow')
    assert.match(await page.locator('.notice').innerText(), /1 首下架/)
    assert.doesNotMatch(await page.locator('#content').innerText(), /新增 0/)
    await assertSingleToolbar()
    await button('manage')
    assert.equal(await page.locator('[data-act=removePicked]').count(), 0)
    await click('.pickRow .title')
    await button('morePicked')
    await button('batch')
    await button('batchList')
    await wait('.batchRow')
    assert.equal(await page.locator('.batchRow').count(), 1)
    await button('close')
    await button('donePicking')
    await button('batch')
    await button('batchList')
    await wait('.batchRow')
    assert.equal(await page.locator('.batchRow').count(), 2)
    assert.match(await page.locator('.batchRow option').first().innerText(), /测试专辑/)
    assert((await page.locator('#panel').boundingBox()).width > 550)
    await ss('dark-batch')
    await button('batchPreview')
    assert.equal(await calls('stream'), 1)
    await page.locator('.batchRow input').first().check()
    await page.locator('.batchRow select').first().selectOption('1')
    assert.equal(await page.locator('.batchRow input').first().isChecked(), false)
    await button('batchConfirm')
    await wait('dialog #toast.visible')
    assert.equal(await page.evaluate(() => window.calls.includes('apply')), false)
    await page.locator('.batchRow input').first().check()
    await button('batchConfirm')
    await page.waitForFunction(() =>
      document.querySelector('#panel').textContent.includes('已确认写入 1 首'),
    )
    assert.equal(await page.evaluate(() => window.calls.filter((c) => c === 'apply').length), 1)
    assert.equal(await page.locator('#panel p').innerText(), '已确认写入 1 首。')
    await button('close')
    await button('batch')
    await button('batchList')
    await page.locator('.batchRow select').first().selectOption('1')
    await page.locator('.batchRow input').first().check()
    await button('batchConfirm')
    await page.waitForFunction(() => document.querySelector('#panel').textContent.includes('跳过 1 首'))
    assert.equal(await calls('apply'), 1)
    await button('close')
    await click('aside [data-s=ne]')
    await wait('dialog .profile')
    assert(
      await page.locator('dialog .profile').evaluate((el) => {
        const rgb = (css) => css.match(/\d+/g).slice(0, 3).map(Number)
        const c = getComputedStyle(el)
        return Math.max(...rgb(c.backgroundColor)) < 100 && Math.min(...rgb(c.color)) > 200
      }),
    )
    await ss('dark-profile')
    await click('#panel [data-act=login]')
    await wait('#qrcode img')
    await button('close')
    assert.equal(await page.evaluate(() => window.calls.includes('logout')), false)
    await button('status')
    assert.equal(await calls('update:check'), 0)
    assert.equal(await page.isChecked('#autoUpdate'), false)
    assert.equal(await page.inputValue('#updateProxy'), 'music')
    await page.selectOption('#proxy', 'direct')
    await page.selectOption('#updateProxy', 'system')
    assert.match(await page.locator('#updateBox').innerText(), /当前版本 v0.1.0/)
    await button('updateCheck')
    assert.match(await page.locator('#updateBox').innerText(), /暂未发布/)
    assert.equal(await page.evaluate(() => window.updateRoute), 'system')
    assert.equal(await page.inputValue('#proxy'), 'direct')
    await page.evaluate(() => {
      window.response = 'error'
    })
    await button('updateCheck')
    assert.match(await page.locator('.updateError').innerText(), /签名无效/)
    await page.evaluate(() => {
      window.response = 'current'
    })
    await button('updateCheck')
    assert.match(await page.locator('#updateBox').innerText(), /已是最新/)
    await page.evaluate(() => {
      window.response = 'available'
      window.holdDownload = true
    })
    await button('updateCheck')
    await wait('#report.hasUpdate')
    assert.match(await page.locator('#updateBox').innerText(), /v0.2.0/)
    assert.equal(await page.locator('.releaseNotes test').count(), 0)
    await ss('update-available')
    await button('updateDismiss')
    assert.equal(await page.locator('#report.hasUpdate').count(), 0)
    await button('updateCheck')
    assert.equal(await page.locator('#report.hasUpdate').count(), 0)
    await page.evaluate(() => {
      window.nextVersion = '0.3.0'
    })
    await button('updateCheck')
    await wait('#report.hasUpdate')
    assert.match(await page.locator('#updateBox').innerText(), /v0.3.0/)
    assert.equal(await calls('update:download'), 0)
    await button('updateDownload')
    await wait('#updateProgress')
    assert.equal(await page.evaluate(() => window.updateRoute), 'system')
    assert.equal(await page.locator('#updatePercent').textContent(), '45%')
    assert(await page.locator('#report').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await ss('dark-update')
    await button('home')
    await button('status')
    assert.equal(await page.locator('#updatePercent').textContent(), '45%')
    await button('updateCancel')
    await wait('[data-act=updateDownload]')
    await page.evaluate(() => {
      window.holdDownload = false
    })
    await button('updateDownload')
    await wait('[data-act=updateConfirm]')
    assert.equal(await calls('update:install'), 0)
    await button('updateConfirm')
    await button('close')
    assert.equal(await calls('update:install'), 0)
    await button('home')
    await click('.songrow[data-i="0"] .title')
    await page.waitForFunction(() => !window.player.paused)
    await button('status')
    await button('updateConfirm')
    await button('updateInstall')
    await wait('.updateError')
    assert.match(await page.locator('.updateError').innerText(), /已恢复原版本/)
    assert.equal(await page.evaluate(() => window.savedBeforeInstall), true)
    assert.equal(await page.evaluate(() => window.player.paused), false)
    await page.check('#autoUpdate')
    await page.reload()
    await wait('.songrow')
    assert.equal(await calls('update:check'), 0)
    await page.evaluate(() => {
      localStorage.updateLastCheck = '0'
    })
    await page.reload()
    await page.waitForFunction(() => window.calls.includes('update:check'))
    assert.equal(await calls('update:download'), 0)
    assert.equal(await page.locator('audio').count(), 0)
    assert.equal(await page.evaluate(() => window.updateRoute), 'system')
    await button('media')
    await wait('.songrow .local')
    await page.evaluate(() => {
      window.cancelFolder = true
    })
    await button('chooseFolder')
    assert.equal(await page.locator('.songrow .local').count(), 1)
    assert.doesNotMatch(await page.locator('#toast').innerText(), /曲库已更新/)
    await button('rescan')
    assert.match(await page.locator('.notice').innerText(), /1 个文件夹.*保留.*3 个.*2 首歌使用文件名/)
    await page.evaluate(() => {
      window.cancelFolder = false
    })
    await button('chooseFolder')
    await button('start')
    await wait('#quality:disabled')
    await page.evaluate(() => {
      window.player.currentTime = 75
      window.player.tick()
      window.send('audio:error', { serial: window.player.serial, message: '无法定位', restart: true })
    })
    await wait('#failure')
    assert.equal(await page.evaluate(() => JSON.parse(localStorage['db-position']).time), 0)
    const opensBeforeRetry = await calls('native:open')
    await click('#play')
    await page.waitForFunction(() => window.player.currentTime === 0 && !window.player.paused)
    assert.equal(await calls('native:open'), opensBeforeRetry + 1)
    await button('overlay')
    await page.waitForFunction(() => window.line?.text === '原文' && window.line.translation === '译文')
    await button('overlay')
    await button('sleep')
    await page.fill('#minutes', '12')
    await page.press('#minutes', 'Enter')
    assert.equal(await page.evaluate(() => Math.round((window.timer.until - Date.now()) / 60000)), 12)
    await button('sleep')
    await click('[data-time="15"]')
    await wait('#sleep.on')
    const until = await page.evaluate(() => window.timer.until)
    await button('sleep')
    await button('extendTimer')
    assert.equal(await page.evaluate(() => window.timer.until), until + 600000)
    await button('sleep')
    await click('[data-time=end]')
    assert.equal(await page.evaluate(() => window.timer.end), true)
    await button('sleep')
    await button('stopTimer')
    await button('effects')
    await page.waitForSelector('#outputDevice option[value=USB]', { state: 'attached' })
    await page.selectOption('#outputDevice', 'USB')
    await page.selectOption('#lufs', '-14')
    await page.selectOption('#fade', '4')
    const deviceQueries = await calls('native:devices')
    await page.focus('#preset')
    await page.selectOption('#preset', '流行')
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.inputValue('#preset'), '摇滚')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'preset')
    assert.equal(await page.inputValue('[data-band="0"]'), '4')
    assert.equal(await page.locator('.bands output').first().textContent(), '+4')
    assert.equal(await calls('native:devices'), deviceQueries)
    assert.equal(await page.inputValue('#outputDevice'), 'USB')
    await page.keyboard.press('ArrowUp')
    await page.locator('[data-band="2"]').evaluate((el) => {
      el.value = 3.5
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await button('presetSave')
    await page.fill('#presetName', '耳机')
    await page.press('#presetName', 'Enter')
    await button('presetRename')
    await page.fill('#presetName', '耳机 2')
    await click('#editPreset [type=submit]')
    assert.equal(await page.inputValue('#preset'), '耳机 2')
    assert.equal(await page.evaluate(() => window.prefs.bands[2]), 3.5)
    assert.equal(await page.evaluate(() => window.prefs.device), 'USB')
    assert(await page.locator('#panel').evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
    await ss('effects')
    await button('presetDelete')
    await click('#editPreset [type=submit]')
    await button('close')
    await button('removeFolder')
    await button('forgetFolder')
    await wait('.empty')
    await page.fill('#q', '歌手')
    await page.press('#q', 'Enter')
    await wait('.kinds')
    await click('[data-kind=lyric]')
    await wait('.snippet')
    await click('[data-kind=playlist]')
    await wait('.hits .card')
    await ss('search-playlists')
    await button('hit')
    await wait('.publicMeta')
    await click('aside [data-act=library]')
    await button('openLink')
    await page.fill('textarea#shareText', '分享歌单\nhttps://music.163.com/playlist?id=22')
    await page.evaluate(() => {
      window.delayLink = true
    })
    await page.press('#shareText', 'Control+Enter')
    await wait('#linkProgress')
    await button('close')
    await page.evaluate(() => {
      window.delayLink = false
      window.finishLink()
    })
    await wait('[data-act=openLink]')
    await page.fill('#q', '来自分享 https://music.163.com/playlist?id=22')
    await wait('#suggestions [data-act=hint]')
    await page.press('#q', 'Enter')
    await wait('.publicMeta')
    await button('effects')
    await page.evaluate(() => {
      window.delayWrites = true
      window.player.currentTime = 2.7
      window.player.tick()
      const band = document.querySelector('[data-band="2"]')
      band.value = 5.5
      band.dispatchEvent(new Event('input', { bubbles: true }))
      window.send('app:quit')
    })
    await page.waitForFunction(() => !!window.finishedExit)
    assert.deepEqual(await page.evaluate(() => window.finishedExit), { time: 2.7, band: 5.5 })
    await require('./batch.cjs')({ page, click, button, wait, calls, ss })
    assert.deepEqual(errs, [])
    console.log(
      'UI fixture PASS | QR / cancel / restore / aggregated search / favorite / add / conflict / remove / match / logout / seek / retry cap / history / queue / local lists / import-export / pagination / batch opt-in / rescan / artist navigation / proxy / lyrics / dark UI / loop / manual errors / portable updates / title bar / bulk playlist management',
    )
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
