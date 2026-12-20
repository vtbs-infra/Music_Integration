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
        album: '测试专辑',
        ms: 245000,
        vip: id % 2 === 1,
        cover: '',
      })
      const snap = () => ({
        revision: 'abc',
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
      // Browser-level fixture: emulate asynchronous media events, no CDN requests.
      let playing = false
      Object.defineProperties(HTMLMediaElement.prototype, {
        src: {
          get() {
            return this.dataset.src || ''
          },
          set(v) {
            this.dataset.src = v
          },
        },
        getAttribute: {
          value: function (k) {
            return k === 'src' ? this.dataset.src : Element.prototype.getAttribute.call(this, k)
          },
        },
        removeAttribute: {
          value: function (k) {
            if (k === 'src') delete this.dataset.src
            else Element.prototype.removeAttribute.call(this, k)
          },
        },
        duration: {
          get() {
            return 245
          },
        },
        readyState: {
          get() {
            return 4
          },
        },
        paused: {
          get() {
            return !playing
          },
        },
        currentTime: {
          get() {
            return this.pos || 0
          },
          set(v) {
            this.pos = v
          },
        },
        play: {
          value: async function () {
            playing = true
            this.dispatchEvent(new Event('playing'))
          },
        },
        pause: {
          value: function () {
            playing = false
            this.dispatchEvent(new Event('pause'))
          },
        },
        load: {
          value: function () {
            this.pos = 0
            if (this.src) setTimeout(() => this.dispatchEvent(new Event('loadedmetadata')), 20)
          },
        },
      })
      if (!localStorage.fixture) {
        localStorage.favorites = JSON.stringify([track('ne', 6)])
        localStorage.volume = '3.7'
        localStorage.fixture = '1'
      }
      window.__TAURI__ = {
        core: {
          invoke: async (cmd, { source: s, action, args }) => {
            window.calls.push(action)
            switch (action) {
              case 'load':
                return JSON.parse(localStorage.getItem('db-' + args.key) || 'null')
              case 'save':
                localStorage.setItem('db-' + args.key, JSON.stringify(args.value))
                return
              case 'stream':
                if (window.unavailable) throw '暂时没有版权'
                return { url: 'https://audio.test/' + args.track.id, actual: 'standard', format: 'mp3' }
              case 'charts':
                return [{ id: 1, name: '测试榜单' }]
              case 'suggest':
                return []
              case 'lyrics':
                return '[00:00.00]歌词'
              case 'account':
                if(s==='qq' && localStorage.qqFixture)return {account:{uid:'123',nickname:'QQ 账号'},directory:{lists:[]}}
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
                if (args.page === 2) return [track(s, 6)]
                if (args.q === '延迟') await new Promise((r) => setTimeout(r, 400))
                return [track(s, 3), track(s, 4)]
              case 'directory':
                if(s==='qq')return {lists:[{id:'qq1',name:'跨平台来源',count:50,editable:false}]}
                return directory()
              case 'cached':
                return null
              case 'pull':
                if(s==='qq'){
                  if(window.pullFailure)throw '未能读取云端歌单'
                  return {...snap(),songs:[track('qq',3),track('qq',4)],missing:1,plus:0,minus:0}
                }
                return snap()
              case 'apply': {
                if (s !== 'ne' || args.edit.uid !== account.uid || args.id !== '11')
                  throw Error('invalid account or playlist')
                let list = snap().songs
                const { song, add } = args.edit
                if (window.conflict) throw '云端歌单已变更，已暂停移除。请刷新并重新确认'
                if (add) list.push(track(s, Number(song)))
                else list = list.filter((t) => t.id !== song)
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
    await wait('.songrow')
    assert.equal(await page.locator('header #user').isVisible(), false)
    assert.equal(await page.locator('header #refresh').isVisible(), true)
    assert.equal(await page.locator('aside [data-act="account"]').count(), 3)
    assert.equal(await page.locator('.hero [data-act="login"]').isVisible(), true)
    await ss('wide')
    await page.setViewportSize({ width: 850, height: 610 })
    await ss('compact')
    assert(
      await page.evaluate(
        () => document.querySelector('main').scrollWidth === document.querySelector('main').clientWidth,
      ),
    )
    assert.equal(await page.evaluate(() => document.querySelector('audio').volume), 1)
    assert.equal(await page.evaluate(() => localStorage.favorites), undefined)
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
    await page.waitForFunction(() => !document.querySelector('audio').paused)
    await page.keyboard.press('Space')
    assert.equal(await page.evaluate(() => document.querySelector('audio').paused), true)
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.evaluate(() => document.querySelector('audio').currentTime), 5)
    await page.selectOption('#quality', 'master')
    await page.waitForFunction(() => !document.querySelector('#play').disabled)
    assert.equal(await page.evaluate(() => document.querySelector('audio').currentTime), 5)
    assert.equal(await page.evaluate(() => document.querySelector('audio').paused), true)
    await button('next')
    await page.waitForFunction(() => document.querySelector('.current')?.dataset.i === '2')
    await wait('#failure')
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
    await button('mode')
    await page.waitForFunction(() => !document.querySelector('#play').disabled)
    await click('.songrow:nth-child(6) .title')
    await page.waitForFunction(() => !document.querySelector('#play').disabled)
    await button('prev')
    assert.equal(await page.locator('.current').getAttribute('data-i'), '0')
    await click('#song')
    await wait('#lyrics button')
    await button('status')
    await page.selectOption('#theme', 'dark')
    await page.check('#tray')
    await click('aside [data-act=queue]')
    await ss('dark-queue')
    await page.reload()
    await wait('.songrow')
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
    await click('aside [data-act=library]')
    await page.setInputFiles('#importFile', path)
    await wait('#listName')
    await button('saveName')
    await wait('.songrow')
    assert.equal(await page.locator('.songrow').count(), 20)
    await button('queue')
    await button('clearQueue')
    await button('home')
    await page.evaluate(() => {
      window.unavailable = true
      window.calls = []
    })
    await button('all')
    await page.waitForFunction(() => document.querySelector('#failure').innerText.includes('已暂停'))
    assert.equal(await page.evaluate(() => window.calls.filter((c) => c === 'stream').length), 3)
    await button('dismiss')
    await page.fill('#q', '晴天')
    await page.press('#q', 'Enter')
    await wait('.songrow:nth-child(7)')
    await button('nextSearch')
    await wait('.songrow:nth-child(10)')
    assert.equal(await page.locator('.songrow').count(), 9)
    await page.evaluate(()=>{
      localStorage.login='1'
      localStorage.list='[]'
      localStorage.qqFixture='1'
    })
    await page.reload()
    await wait('.songrow')
    await click('aside [data-act=library]')
    await click('.tabs [data-s=qq]')
    await page.evaluate(()=>{window.pullFailure=true})
    await button('list')
    await wait('.empty')
    assert.match(await page.locator('#content').innerText(),/重新加载/)
    assert.doesNotMatch(await page.locator('#content').innerText(),/歌单是空的/)
    await page.evaluate(()=>{window.pullFailure=false})
    await click('#refresh')
    await wait('.songrow')
    assert.match(await page.locator('.notice').innerText(),/1 首下架/)
    assert.doesNotMatch(await page.locator('#content').innerText(),/新增 0/)
    await button('batch')
    await button('batchList')
    await wait('.batchRow')
    assert.equal(await page.locator('.batchRow').count(),2)
    await button('batchConfirm')
    await wait('dialog #toast.visible')
    assert.equal(await page.evaluate(()=>window.calls.includes('apply')),false)
    await page.locator('.batchRow input').first().check()
    await button('batchConfirm')
    await page.waitForFunction(()=>document.querySelector('#panel').textContent.includes('已确认写入 1 首'))
    assert.equal(await page.evaluate(()=>window.calls.filter(c=>c==='apply').length),1)
    await button('close')
    await click('aside [data-s=ne]')
    await click('#panel [data-act=login]')
    await wait('#qrcode img')
    await button('close')
    assert.equal(await page.evaluate(()=>window.calls.includes('logout')),false)
    assert.deepEqual(errs, [])
    console.log(
      'UI fixture PASS | QR / cancel / restore / aggregated search / favorite / add / conflict / remove / match / logout / seek / retry cap / history / queue / local lists / import-export / pagination / batch opt-in / rescan',
    )
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
