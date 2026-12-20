const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

module.exports = async function testBatch({ page, click, button, wait, calls, ss }) {
  const data = (key) => page.evaluate((k) => JSON.parse(localStorage['db-' + k]), key)
  const count = async (n) =>
    assert.equal(await page.locator('#pickCount').innerText(), '已选 ' + n + ' 首')
  const layout = async () =>
    assert(
      await page.evaluate(() => {
        const fits = (el) => el.clientWidth === el.scrollWidth
        return ['header', 'main', '#pickBar'].every((sel) => fits(document.querySelector(sel)))
      }),
    )
  await page.evaluate(() => {
    const titles = [
      '晚风经过的地方',
      '沿岸',
      '半夏',
      '海上日出',
      '向北的列车',
      '遇见春天',
      '初晴',
      '薄荷冰茶',
    ]
    const artists = ['远山乐队', '林晓', '阿川', '周小安', '夏木', '无名乐团', '南方', '浪花']
    const songs = Array.from({ length: 75 }, (_, i) => ({
      source: ['ne', 'qq', 'kg'][i % 3],
      id: String(101 + i),
      title: titles[i % 8],
      artist: artists[i % 8],
      album: '旅行日记',
      ms: 200000 + i * 12345,
      vip: i % 3 === 1,
    }))
    localStorage.clear()
    localStorage.fixture = '1'
    localStorage.theme = '"dark"'
    localStorage.login = '1'
    localStorage.list = JSON.stringify(songs.slice(0, 5).map((t) => ({ ...t, source: 'ne' })))
    localStorage['db-playlists'] = JSON.stringify([
      { id: 'a', name: '沿海公路', songs },
      { id: 'b', name: '周末出游', songs: [songs[0]] },
    ])
  })
  await page.reload()
  await wait('.songrow')
  await click('aside [data-act=library]')
  await button('local')
  await button('manage')
  assert(await page.isDisabled('[data-act=removePicked]'))
  await layout()
  await click('.pickRow .title')
  await page
    .locator('.pickRow')
    .nth(2)
    .click({ modifiers: ['Shift'] })
  await count(3)
  assert(await page.locator('#pickAll').evaluate((el) => el.indeterminate))
  assert.equal(await calls('native:open'), 0)
  assert(
    await page
      .locator('.pickRow')
      .evaluateAll((rows) => rows.every((row) => getComputedStyle(row).borderRadius === '0px')),
  )
  await ss('batch-compact')
  await page.setViewportSize({ width: 1001, height: 650 })
  await layout()
  await page.setViewportSize({ width: 1176, height: 790 })
  await layout()
  await page.mouse.move(3, 3)
  await ss('batch-manage')
  await click('#queue')
  await wait('#queueDrawer')
  await click('#minimize')
  assert.equal(await calls('minimize'), 1)
  await page.keyboard.press('Escape')
  await count(3)
  await button('invert')
  await count(72)
  await page.keyboard.press('Control+a')
  await count(75)
  assert.equal(await page.locator('.pickRow input:checked').count(), 60)
  await button('more')
  assert.equal(await page.locator('.pickRow input:checked').count(), 75)
  await page.locator('.pickRow').last().scrollIntoViewIfNeeded()
  assert(await page.locator('#pickBar').evaluate((el) => el.getBoundingClientRect().top >= 0))
  await page.fill('#filter', '沿岸')
  await count(10)
  await page.fill('#filter', '')
  await count(10)
  await page.check('#free')
  await count(6)
  await page.uncheck('#free')
  await count(6)
  await page.selectOption('#sort', 'artist')
  await count(6)
  await page.selectOption('#sort', '')
  await page.keyboard.press('Escape')
  await button('manage')
  await count(0)
  await click('.pickRow input')
  await page
    .locator('.pickRow input')
    .nth(20)
    .click({ modifiers: ['Shift'] })
  await count(21)
  await button('morePicked')
  await button('batch')
  await button('batchList')
  await button('batchNext')
  await wait('[data-act=batchConfirm]')
  assert.equal(await page.locator('.batchRow').count(), 1)
  await button('close')
  await button('donePicking')
  await button('manage')
  await click('.pickRow input')
  await page.locator('.pickRow input').nth(1).click()
  await button('queuePicked')
  await button('queuePicked')
  assert.deepEqual(
    (await data('queue')).songs.map((t) => t.id),
    ['101', '102'],
  )
  assert.equal(await calls('native:open'), 0)
  await button('playPicked')
  assert.equal(await calls('native:open'), 1)
  assert.deepEqual(
    (await data('queue')).songs.map((t) => t.id),
    ['101', '102'],
  )
  await button('morePicked')
  await button('favoritePicked')
  assert.equal((await data('favorites')).length, 2)
  await button('morePicked')
  await button('export')
  const download = page.waitForEvent('download')
  await button('json')
  assert.deepEqual(
    JSON.parse(readFileSync(await (await download).path(), 'utf8')).songs.map((t) => t.id),
    ['101', '102'],
  )
  await button('toLocal')
  await button('localChoose')
  assert.deepEqual(
    (await data('playlists')).map((l) => l.songs.length),
    [75, 2],
  )
  await page.locator('.pickRow input').nth(2).click()
  await button('movePicked')
  await button('moveChoose')
  assert.match(await page.innerText('#panel'), /2 首已在目标/)
  await page.evaluate(() => {
    window.failSave = 'playlists'
  })
  await button('confirmMove')
  assert.deepEqual(
    (await data('playlists')).map((l) => l.songs.length),
    [75, 2],
  )
  await page.evaluate(() => {
    window.failSave = ''
  })
  await button('confirmMove')
  assert.deepEqual(
    (await data('playlists')).map((l) => l.songs.length),
    [72, 3],
  )
  await button('manage')
  await click('.pickRow input')
  await button('removePicked')
  await button('close')
  await count(1)
  assert.equal((await data('playlists'))[0].songs.length, 72)
  await button('removePicked')
  await button('confirmRemovePicked')
  assert.equal((await data('playlists'))[0].songs.length, 71)
  await button('manage')
  await click('.pickRow input')
  await button('movePicked')
  await button('createMove')
  await page.fill('#listName', '新歌单')
  await button('saveName')
  assert.deepEqual(
    (await data('playlists')).map((l) => l.songs.length),
    [1, 70, 3],
  )
  await click('aside [data-act=favorites]')
  await button('manage')
  await click('#pickAll')
  await button('removePicked')
  await button('confirmRemovePicked')
  assert.deepEqual(await data('favorites'), [])
  assert.equal((await data('queue')).songs.length, 2)

  await click('aside [data-act=library]')
  await page.locator('[data-act=list]').nth(1).click()
  await button('manage')
  assert.equal(await page.locator('[data-act=removePicked]').count(), 0)
  await click('#back')
  await button('list')
  await button('manage')
  await click('#pickAll')
  await button('removePicked')
  assert.match(await page.innerText('#panel'), /测试用户/)
  assert.equal(await calls('apply'), 0)
  await page.evaluate(() => {
    window.failSong = '102'
  })
  await button('confirmRemovePicked')
  await wait('[data-act=resync]')
  assert.equal(await calls('apply'), 2)
  await count(4)
  assert.equal(await page.locator('[data-act=removePicked]').count(), 0)
  await page.evaluate(() => {
    window.failSong = ''
    window.holdEdit = true
  })
  await button('resync')
  await button('manage')
  await click('#pickAll')
  await button('removePicked')
  await button('confirmRemovePicked')
  await button('stopRemoving')
  await page.evaluate(() => {
    window.holdEdit = false
    window.releaseEdit()
  })
  await page.waitForFunction(() => document.querySelector('#panel').innerText.includes('剩余 3 首'))
  assert.equal(await calls('apply'), 3)
  await button('close')
  await count(3)
  await button('removePicked')
  await button('confirmRemovePicked')
  await page.waitForFunction(() =>
    document.querySelector('#panel').innerText.includes('已确认移除 3 首'),
  )
  assert.equal(await calls('apply'), 6)
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.list)), [])
}
