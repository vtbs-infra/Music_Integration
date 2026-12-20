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
    page.on('pageerror', (e) => errs.push(e.message))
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
      window.__TAURI__ = {
        core: {
          invoke: async (cmd, { source: s, action, args }) => {
            window.calls.push(action)
            switch (action) {
              case 'account':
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
                localStorage.clear()
                return
              case 'chart':
                return Array.from({ length: 20 }, (_, i) => track(s, i))
              case 'search':
                return [track(s, 3), track(s, 4)]
              case 'directory':
                return directory()
              case 'cached':
                return null
              case 'pull':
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
    await button('favorite')
    await button('favorites')
    assert.equal(await page.locator('.songrow').count(), 1)
    await click('aside [data-act="account"][data-s="ne"]')
    await wait('#qrcode img')
    await button('close')
    await button('home')
    await click('.hero [data-act="login"]')
    await wait('.card')
    assert.equal(await page.locator('header #user').isVisible(), true)
    await button('list')
    await wait('.songrow')
    await ss('playlist')
    await button('findForList')
    await page.fill('#q', '晴天')
    await page.press('#q', 'Enter')
    await wait('.songrow')
    assert.equal(await page.locator('.songrow').count(), 2)
    await button('add')
    await wait('[data-act="confirm"]')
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
    await button('user')
    await button('logout')
    await wait('.hero')
    assert.equal(await page.locator('header #user').isVisible(), false)
    assert.deepEqual(errs, [])
    console.log(
      'UI fixture PASS | QR / cancel / restore / aggregated search / favorite / add / conflict / remove / match / logout',
    )
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
