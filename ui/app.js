import { icon } from './icons.js'
import {
  merge,
  duration,
  same,
  safeImage,
  keyOf,
  distinct,
  lyricView,
  filterTracks,
  trackData,
  encodeList,
  decodeList,
} from './core.js'
import { TrackSelection, editLocalLists } from './selection.js'
import { soundPanel } from './sound.js'
import { createTransport } from './transport.js'
import { createUpdater } from './updates.js'
const $ = (id) => document.getElementById(id)
const ui = $('content'),
  panel = $('panel'),
  output = { volume: 0.6, muted: false },
  bridge = {
    listen: (name, fn) => window.__TAURI__.event.listen(name, fn),
    command: (action, args = {}) => window.__TAURI__.core.invoke('audio_command', { action, args }),
  },
  main = document.querySelector('main')
const call = (source, action, args = {}) =>
  window.__TAURI__.core.invoke('request', { source, action, args })
const platforms = { ne: '网易云音乐', qq: 'QQ 音乐', kg: '酷狗音乐', local: '本地音乐' },
  keys = ['ne', 'qq', 'kg']
const titles = { ne: '网易云热歌榜', qq: 'QQ 音乐热歌榜', kg: '酷狗 TOP 500' }
const quality = {
  standard: '标准',
  higher: '较高',
  high: '极高',
  exhigh: '极高',
  lossless: '无损',
  hires: 'Hi-Res',
  jymaster: '超清母带',
  sky: '沉浸环绕声',
  jyeffect: '高清环绕声',
  HQ: '极高',
  高品: '极高',
}
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>'"]/g,
    (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[x],
  )
const badge = (s) => `<i class="logo ${s}">${icon(s, 19)}</i>`
const btn = (act, label, ico, cls = 'alt', attr = '') =>
  `<button class="btn ${cls}" data-act="${act}" ${attr}>${ico ? icon(ico, 16) : ''}${esc(label)}</button>`
const ib = (act, title, ico, extra = '', cls = '') =>
  `<button class="icon ${cls}" data-act="${act}" title="${esc(title)}" aria-label="${esc(title)}" ${extra}>${icon(ico)}</button>`
const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false })
const date = (epoch) => new Date(epoch * 1000).toLocaleString('zh-CN', { hour12: false })
const load = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? d
  } catch {
    return d
  }
}
const save = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v))
  } catch {
    toast('本地空间不足，本次修改未能保存')
  }
}
let page = { type: 'home', s: 'ne' },
  backStack = [],
  generation = 0,
  qrGeneration = 0,
  challenge = null,
  busy = false
let picking = null,
  selection = [],
  catalog = [],
  result = {},
  charts = {},
  accounts = {},
  dirs = {},
  directoryErrors = {},
  syncing = {},
  history = [],
  pagesize = 60
let favorites = [],
  localLists = [],
  recent = [],
  queue = [],
  index = -1,
  playing = null,
  mode = 0,
  toastId
let shuffleHistory = [],
  dragging = false,
  failedTrack = null,
  lastSave = -1,
  savedPosition = 0
let addingSeq = 0,
  preview = null,
  tray = false,
  proxyMode = 'direct',
  chartOptions = {},
  accountEpoch = {},
  searchHistory = load('searchHistory', []),
  playListContext = load('playListContext', false) === true
const failures = new Set(),
  modes = ['列表循环', '单曲循环', '随机播放']
const writes = new Map()
const unavailable = new Set()
async function localRead(key) {
  try {
    return await call('local', 'load', { key })
  } catch (e) {
    unavailable.add(key)
    toast('部分本机数据无法读取，已保留原数据。请检查磁盘并重启音桥')
    return null
  }
}
function localSave(key, value) {
  if (unavailable.has(key)) {
    toast('本机数据读取异常，本次修改仅在运行期间保留')
    return Promise.resolve()
  }
  const copy = structuredClone(value)
  const previous = writes.get(key) || Promise.resolve()
  const task = previous.catch(() => {}).then(() => call('local', 'save', { key, value: copy }))
  writes.set(key, task)
  task
    .catch(() => toast('本机数据未能保存，请检查磁盘空间'))
    .finally(() => {
      if (writes.get(key) === task) writes.delete(key)
    })
  return task
}
const asTracks = (rows) => (Array.isArray(rows) ? distinct(rows.map(trackData).filter(Boolean)) : [])
async function restoreLocal() {
  const [fav, lists, played, saved, position, closeToTray, proxy] = await Promise.all(
    ['favorites', 'playlists', 'history', 'queue', 'position', 'tray', 'proxy'].map(localRead),
  )
  favorites = asTracks(fav ?? load('favorites', []))
  localLists = (Array.isArray(lists) ? lists : []).map((l) => ({ ...l, songs: asTracks(l.songs) }))
  recent = asTracks(played)
  queue = asTracks(saved?.songs)
  index = queue.findIndex((t) => keyOf(t) === (position?.key ?? saved?.current))
  playing = queue[index] || null
  savedPosition =
    playing && position?.key === keyOf(playing) && Number.isFinite(position.time)
      ? Math.max(0, position.time)
      : 0
  shuffleHistory = Array.isArray(position?.history) ? position.history : []
  tray = closeToTray === true
  proxyMode = proxy === 'system' ? 'system' : 'direct'
  if (fav == null && favorites.length && !unavailable.has('favorites')) {
    await localSave('favorites', favorites)
    localStorage.removeItem('favorites')
  }
}
function savePosition() {
  const clock = playing ? elapsed() : 0
  lastSave = clock
  localSave('position', { key: keyOf(playing), time: clock, history: shuffleHistory })
}
function saveQueue() {
  transport.cancelPreload()
  localSave('queue', { songs: queue })
  savePosition()
  counts()
  if (!$('queueDrawer').hidden) renderDrawer()
}
function counts() {
  for (const [type, n] of [
    ['favorites', favorites.length],
    ['queue', queue.length],
  ]) {
    const el = document.querySelector('aside [data-act="' + type + '"] small')
    if (el) el.textContent = n
  }
}
function stopPreview(send = true) {
  if (!preview) return
  const serial = preview.serial
  preview.el.innerHTML = icon('play')
  preview = null
  if (send) bridge.command('previewStop', { serial }).catch(toast)
}
const isFavorite = (t) => favorites.some((x) => same(x, t))
const log = (s, event, text, ok = true) => {
  history.unshift({ s, event, text, ok, time: stamp() })
  history.length = Math.min(120, history.length)
  if (page.type === 'status') render()
}
function toast(text) {
  $('toast').textContent = String(text)
  $('toast').classList.add('visible')
  clearTimeout(toastId)
  toastId = setTimeout(() => $('toast').classList.remove('visible'), 3900)
}
function resetPanel() {
  panel.classList.remove('contextPopover')
  panel.style.left = ''
  panel.style.top = ''
  panel.style.margin = ''
}
function hide() {
  if (busy) return
  removal = null
  batch = null
  addingSeq++
  stopPreview()
  document.body.append($('toast'))
  qrGeneration++
  if (challenge) {
    call(challenge.s, 'cancel', { nonce: challenge.nonce }).catch(() => {})
    challenge = null
  }
  panel.close()
  resetPanel()
  panel.innerHTML = ''
}
function modal(title, html) {
  clearTimeout(toastId)
  $('toast').classList.remove('visible')
  document.body.append($('toast'))
  resetPanel()
  panel.innerHTML = `<div class="modalHead"><h2>${esc(title)}</h2>${ib('close', '关闭', 'close')}</div>${html}`
  panel.append($('toast'))
  if (!panel.open) panel.showModal()
}
panel.addEventListener('cancel', (e) => {
  e.preventDefault()
  hide()
})
panel.addEventListener('click', (e) => {
  if (e.target === panel && !busy) {
    const r = panel.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) hide()
  }
})
const spinner = '<span class="spin"></span>'
const empty = (title, desc, action = '', ico = 'disc') =>
  `<div class="empty"><div class="emblem">${icon(ico, 28)}</div><b>${esc(title)}</b><p>${esc(desc)}</p>${action}</div>`
const notice = (text, action = '') => `<div class="notice"><span>${esc(text)}</span>${action}</div>`
function sidebar() {
  const nav = [
    ['home', '发现音乐', 'home'],
    ['library', '我的歌单', 'library'],
    ['media', '本地音乐', 'local'],
    ['favorites', '本地收藏', 'heart'],
    ['recent', '最近播放', 'clock'],
    ['queue', '播放队列', 'queue'],
  ]
  $('side').innerHTML = `<div class="label">音乐库</div>${nav
    .map(
      ([key, label, ico]) =>
        `<button class="side ${page.type === key || (key === 'library' && ['list', 'local'].includes(page.type)) ? 'active' : ''}" data-act="${key}">${icon(ico, 19)}${label}${['favorites', 'queue'].includes(key) ? `<small>${key === 'queue' ? queue.length : favorites.length}</small>` : ''}</button>`,
    )
    .join('')}
 <div class="label providers">音乐账号</div>${keys
   .map(
     (
       s,
     ) => `<button data-act="account" data-s="${s}" class="side platform ${accounts[s] && !directoryErrors[s] ? 'signed' : ''}">${badge(s)}${platforms[s]}
 ${directoryErrors[s] ? '<i class="alertDot" title="账号需要处理"></i>' : ''}<small class="clip" title="${esc(directoryErrors[s] || accounts[s]?.nickname || '')}">${syncing[s] ? spinner : esc(accounts[s]?.nickname || (directoryErrors[s] ? '异常' : accounts[s] ? '已登录' : '登录'))}</small></button>`,
   )
   .join('')}`
  $('back').disabled = !backStack.length
  $('queue').innerHTML = icon('queue', 21)
  $('queue').classList.toggle('on', !$('queueDrawer').hidden)
  $('report').classList.toggle('active', page.type === 'status')
}
function go(next, back = false) {
  picking = null
  clearSuggest()
  closeDrawer()
  if (
    !back &&
    (next.type !== page.type ||
      next.s !== page.s ||
      next.q !== page.q ||
      next.id !== page.id ||
      next.kind !== page.kind ||
      next.name !== page.name ||
      next.item !== page.item ||
      next.chart !== page.chart ||
      next.adding !== page.adding)
  )
    backStack = [...backStack.slice(-24), page]
  page = next
  pagesize = 60
  main.scrollTop = 0
  generation++
  $('q').value = page.q || ''
  if (page.type === 'home') home()
  else if (page.type === 'search') search()
  else if (page.type === 'list') openList()
  else if (page.type === 'publicList') openPublic()
  else if (page.type === 'media') openMedia()
  else if (page.type === 'collection') collection()
  else render()
}
function tabs(all = false) {
  return `<nav class="tabs">${(all ? ['all', ...keys] : keys).map((s) => `<button data-act="tab" data-s="${s}" class="${page.s === s ? 'selected' : ''}">${s === 'all' ? '全部' : platforms[s]}</button>`).join('')}</nav>`
}
const heading = (title, sub = '', action = '') =>
  `<div class="heading"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${action}</div>`
const playAll = () =>
  picking
    ? '<span class="pickHint">按住 Shift 连选 · Ctrl+A 全选 · Esc 退出</span>'
    : btn('all', '播放全部', 'play', 'solid', selection.length ? '' : 'disabled')
function coverUrl(t, size = 160) {
  return t?.source === 'local' && t.hasCover && /^[a-f0-9]{16}$/.test(t.id)
    ? 'http://swlocal.localhost/cover/' + t.id
    : safeImage(t?.cover, size)
}
function thumb(t, size = 160) {
  let src = coverUrl(t, size)
  return `<span class="thumb">${icon('note', 19)}${src ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(src)}" alt="">` : ''}</span>`
}
document.addEventListener(
  'error',
  (e) => {
    if (
      e.target.tagName === 'IMG' &&
      (e.target.parentElement?.classList.contains('thumb') || e.target.classList.contains('ambient'))
    )
      e.target.remove()
  },
  true,
)
function table(rows, emptyText = '还没有歌曲', hint = '', action = '') {
  selection = rows
  const limit = ['search', 'collection'].includes(page.type) ? rows.length : pagesize
  if (!rows.length) return empty(emptyText, hint, action)
  return `<div class="tracks ${picking ? 'selectable' : ''} ${page.type === 'home' ? 'chart' : ''}"><div class="row th"><span>${picking ? '' : '#'}</span><span>歌曲</span><span>歌手</span><span>来源</span><span>时长</span>${picking ? '' : '<span>操作</span>'}</div>${rows
    .slice(0, limit)
    .map((t, i) => {
      const active = activeRow(t, i)
      const title = `${thumb(t)}<span>${esc(t.title)}</span>${t.vip ? '<em>VIP</em>' : ''}`
      const meta = `<span class="provider">${badge(t.source)}${platforms[t.source]}</span>
 <span class="length">${duration(t.ms / 1000)}</span>`
      if (picking)
        return `<label class="row songrow pickRow ${active ? 'current' : ''}" data-i="${i}">
        <input type="checkbox" aria-label="选择 ${esc(t.title + ' · ' + t.artist)}">
        <span class="title" title="${esc(t.title + ' · ' + t.album)}">${title}</span>
        <span class="muted clip">${esc(t.artist || '未知歌手')}</span>${meta}</label>`
      const fav = isFavorite(t)
      const del = page.type === 'list' && page.s === 'ne' && page.item.editable
      const rm = page.type === 'queue'
      const id = `data-i="${i}"`
      return `<div draggable="${rm}" class="row songrow ${active ? 'current' : ''}" ${id}>
 <button class="rank" data-act="start" title="播放"><span>${active ? icon('equal', 16) : String(i + 1).padStart(2, '0')}</span>${icon('play', 13)}</button>
 <button class="title" data-act="start" title="${esc(t.title + ' · ' + t.album)}">${title}</button>
 <button class="artist muted clip" data-act="artist" title="${esc(t.artist)}">${esc(t.artist || '未知歌手')}</button>
 ${meta}<div class="ops">
 ${ib('favorite', fav ? '取消本地收藏' : '收藏到本地', 'heart', '', fav ? 'liked' : '')}
 ${ib('addQueue', '下一首播放', 'add')}
 ${ib('add', page.adding ? '添加到目标歌单' : '添加到网易云歌单', 'plus')}
 ${rm ? ib('removeQueue', '从队列移除', 'minus') : del ? ib('remove', '从这张网易云歌单移除', 'minus') : page.type === 'local' ? ib('removeLocal', '从本地歌单移除', 'minus') : ''}
 <button class="icon dots" data-act="menu" title="更多操作" aria-label="更多操作">•••</button>
 </div></div>${t.snippet ? `<div class="snippet">${esc(t.snippet)}</div>` : ''} `
    })
    .join(
      '',
    )}</div>${rows.length > limit ? `<div class="more">${btn('more', '显示更多 · ' + pagesize + ' / ' + rows.length, '')}</div>` : ''}`
}
function activeRow(t, i) {
  return page.type === 'queue' ? i === index : same(playing, t)
}
function paintRows() {
  for (const row of ui.querySelectorAll('.songrow')) {
    const i = +row.dataset.i,
      t = selection[i]
    if (!t) continue
    const active = activeRow(t, i)
    if (picking) {
      row.classList.toggle('current', active)
      continue
    }
    if (row.classList.contains('current') !== active) {
      row.classList.toggle('current', active)
      row.querySelector('.rank span').innerHTML = active
        ? icon('equal', 16)
        : String(i + 1).padStart(2, '0')
    }
    const heart = row.querySelector('[data-act=favorite]'),
      fav = isFavorite(t)
    heart.classList.toggle('liked', fav)
    heart.title = fav ? '取消本地收藏' : '收藏到本地'
    heart.setAttribute('aria-label', heart.title)
  }
  counts()
  if (!$('queueDrawer').hidden) renderDrawer()
}
function filters() {
  return `<div class="filters">
    <input id="filter" type="search" placeholder="筛选歌名或歌手" value="${esc(page.filter || '')}">
    <label><input id="free" type="checkbox" ${page.free ? 'checked' : ''}> 非 VIP</label>
    <select id="sort" aria-label="排序">${[
      ['', '原始顺序'],
      ['title', '歌名'],
      ['artist', '歌手'],
      ['ms', '时长'],
    ]
      .map(
        ([value, text]) =>
          `<option value="${value}" ${value === page.order ? 'selected' : ''}>${text}</option>`,
      )
      .join('')}</select>
    <span id="filterCount">${selection.length} 首</span>
    ${!picking && sourceRows().length ? btn('manage', '批量管理', 'manage', 'alt', page.loading ? 'disabled' : '') : ''}</div>`
}
function sourceRows() {
  if (['list', 'publicList', 'media'].includes(page.type)) return page.snap?.songs || []
  if (page.type === 'local') return localLists.find((l) => l.id === page.id)?.songs || []
  if (page.type === 'recent') return recent
  return favorites
}
function filteredSongs() {
  const songs = sourceRows()
  if (!songs.length) picking = null
  const rows = filterTracks(songs, page)
  if (!picking) return rows
  const unique = distinct(rows)
  picking.reconcile(unique)
  return unique
}
function canRemoveCloud() {
  return (
    page.type === 'list' &&
    page.s === 'ne' &&
    page.item.editable &&
    page.snap?.revision &&
    !page.loading &&
    !page.cached &&
    !!accounts.ne
  )
}
function pickBar() {
  const canRemove = ['local', 'favorites'].includes(page.type) || canRemoveCloud()
  return `<div id="pickBar" role="group" aria-label="批量管理">
    <label title="选择全部筛选结果，包含尚未展开的曲目"><input type="checkbox" id="pickAll">全选</label>
    <button data-act="invert">反选</button>
    <b id="pickCount" aria-live="polite"></b>
    <div class="fill"></div>
    <div class="pickActions">
      ${btn('playPicked', '播放', 'play', 'solid')}
      ${btn('queuePicked', '加入队尾', 'add')}
      ${btn('toLocal', page.type === 'local' ? '复制到' : '存入歌单', 'library')}
      ${page.type === 'local' ? btn('movePicked', '移动到', 'local') : ''}
      ${canRemove ? btn('removePicked', page.type === 'favorites' ? '取消收藏' : '移除', 'trash', 'danger') : ''}
      ${ib('morePicked', '更多批量操作', 'more')}
    </div>
    ${btn('donePicking', '完成', '')}
  </div>`
}
function syncPicks() {
  if (!picking || !$('pickBar')) return
  const count = picking.keys.size
  $('pickAll').disabled = !selection.length
  $('pickAll').checked = count > 0 && count === selection.length
  $('pickAll').indeterminate = count > 0 && count < selection.length
  $('pickCount').textContent = '已选 ' + count + ' 首'
  for (const el of $('pickBar').querySelectorAll('.pickActions button')) el.disabled = !count
  for (const row of ui.querySelectorAll('.pickRow')) {
    row.querySelector('input').checked = picking.keys.has(keyOf(selection[+row.dataset.i]))
  }
}
function selectedRows() {
  return picking ? picking.selected(selection) : selection
}
function listTable() {
  return (
    filters() +
    (picking ? pickBar() : '') +
    '<div id="filtered">' +
    table(selection, sourceRows().length ? '没有符合筛选条件的歌曲' : '歌单是空的') +
    '</div>'
  )
}
function refreshFilter() {
  page.filter = $('filter').value
  page.free = $('free').checked
  page.order = $('sort').value
  pagesize = 60
  selection = filteredSongs()
  $('filtered').innerHTML = table(selection, '没有符合筛选条件的歌曲')
  $('filterCount').textContent = selection.length + ' 首'
  if (picking) return syncPicks()
  for (const button of ui.querySelectorAll(
    '[data-act=all],[data-act=toLocal],[data-act=batch],[data-act=export]',
  ))
    button.disabled = !selection.length
}
function libraryTools() {
  if (picking) return ''
  const cloud = ['list', 'publicList'].includes(page.type),
    local = page.type === 'local',
    recentPage = page.type === 'recent'
  const disabled = selection.length ? '' : 'disabled'
  const editDisabled = page.snap && !page.loading ? '' : 'disabled'
  const tools = []
  if (cloud)
    tools.push(
      badge(page.s),
      `<b>${platforms[page.s]}</b><span class="access">${page.item.editable ? '可回写' : '只读'}</span>`,
    )
  if (local) tools.push(btn('localFind', '添加歌曲', 'plus'), btn('rename', '重命名', ''))
  if (sourceRows().length) {
    tools.push(
      btn('toLocal', '存入本地歌单', 'library', 'alt', disabled),
      btn('export', '导出', '', 'alt', disabled),
    )
    if (page.type === 'publicList' || (cloud && page.s !== 'ne') || page.type === 'media')
      tools.push(btn('batch', '匹配到网易云', 'sync', 'alt', disabled))
  }
  tools.push('<div class="fill"></div>')
  if (cloud && page.item.editable)
    tools.push(btn('findForList', '添加歌曲', 'plus', 'alt', editDisabled))
  if (page.type === 'list')
    tools.push(btn('refresh', '同步歌单', 'sync', 'alt', page.loading ? 'disabled' : ''))
  if (local) tools.push(btn('deleteList', '删除歌单', 'trash'))
  if (recentPage && recent.length) tools.push(btn('clearHistory', '清空记录', 'trash'))
  return tools.length > 1 ? `<div class="strip libraryTools">${tools.join('')}</div>` : ''
}
function localShelf() {
  return `<div class="sectionTitle"><h2>本地歌单</h2><div class="tools">${btn('import', '导入', '')}${btn('create', '新建歌单', 'plus')}</div></div>
  <div class="grid localGrid">${localLists.map((l, i) => `<button class="card" data-act="local" data-i="${i}">${icon('library')}<div><b class="clip">${esc(l.name)}</b><small>${l.songs.length} 首 · 本机</small></div>${icon('chevron')}</button>`).join('') || '<p class="muted">可将不同平台的歌曲放在一起</p>'}</div>`
}
const updater = createUpdater({
  btn,
  esc,
  load,
  save,
  toast,
  modal,
  async install(restart) {
    if (transport.loading) {
      hide()
      throw '正在加载音频，请稍后再更新'
    }
    const wasPlaying = !transport.paused
    busy = true
    modal('正在安装更新', '<p>' + spinner + '正在保存播放进度并准备重启…</p>')
    try {
      if (wasPlaying) transport.pause()
      sound.flush()
      savePosition()
      await Promise.all([...writes.values()]).catch(() => {
        throw '保存本地数据失败，已暂停安装'
      })
      await restart()
    } catch (e) {
      busy = false
      hide()
      if (wasPlaying) transport.resume()
      throw e
    }
  },
})
function settings() {
  return (
    heading('设置与日志', '运行日志仅保留在本次会话中。', btn('sync', '刷新账号', 'sync')) +
    updater.html() +
    `<div class="settings">
    <label>外观<select id="theme">${[
      ['auto', '跟随系统'],
      ['light', '浅色'],
      ['dark', '深色'],
    ]
      .map(([v, t]) => `<option value="${v}" ${v === theme ? 'selected' : ''}>${t}</option>`)
      .join('')}</select></label>
    <label>网络代理<select id="proxy" ${unavailable.has('proxy') ? 'disabled' : ''}>
      <option value="direct" ${proxyMode === 'direct' ? 'selected' : ''}>直连</option>
      <option value="system" ${proxyMode === 'system' ? 'selected' : ''}>跟随系统代理</option>
    </select></label>
    <label><input type="checkbox" id="tray" ${tray ? 'checked' : ''}> 关闭窗口时最小化到托盘</label>
    <label title="开启后，在榜单或歌单中点播歌曲时会载入当前列表顺序播放"><input type="checkbox" id="playListContext" ${playListContext ? 'checked' : ''}> 点播单曲时载入当前列表</label>
  <small class="proxyHint">网络代理用于平台接口和音频流。更新代理可单独设置。跟随系统时使用 Windows 手动代理和绕过列表。封面由 WebView2 加载。</small>
  </div>
  <p class="muted">空格播放或暂停　← → 快退或快进 5 秒　↑ ↓ 音量　Alt + ← 返回　Ctrl + K 搜索</p>
  <div class="checks">${keys.map((s) => `<button data-act="account" data-s="${s}">${badge(s)}<span>${platforms[s]}</span><b>${directoryErrors[s] ? '需处理' : !accounts[s] ? '未登录' : syncing[s] ? '同步中' : (dirs[s]?.lists?.length || 0) + ' 张歌单'}</b></button>`).join('')}</div>
  <div class="sectionTitle"><h2>运行日志</h2>${btn('clearLog', '清空日志', 'trash')}</div>
  ${history.length ? history.map((r) => `<div class="event">${badge(r.s)}<b>${esc(r.event)}</b><span class="${r.ok ? '' : 'warn'}">${esc(r.text)}</span><time>${r.time}</time></div>`).join('') : empty('暂无运行记录', '账号同步和播放信息会显示在这里。', '', 'log')}`
  )
}
function render() {
  sidebar()
  selection = []
  if (page.type === 'home') {
    const s = page.s,
      tracks = charts[chartKey()]
    const action = accounts[s]
      ? btn('library', '我的歌单', 'library', 'glass', `data-s="${s}"`)
      : btn('login', '登录' + platforms[s], 'login', 'glass', `data-s="${s}"`)
    ui.innerHTML = `<section class="hero s-${s}"><small><span></span> SOUNDWEAVE &nbsp; / &nbsp; CHARTS</small>
    <h1>${esc(page.chartTitle || titles[s])}</h1><p>${tracks?.length ? '当前收录前 ' + tracks.length + ' 首' : '热门单曲精选'} &nbsp; · &nbsp; ${platforms[s]}原平台播放</p>
    <div>${btn('all', '播放全部', 'play', 'bright', tracks?.length ? '' : 'disabled')}${action}</div></section>
    <div class="sectionTitle"><div id="chartPicker">${chartPicker()}</div>${tabs()}</div>
    ${page.error ? notice(page.error, btn('refresh', '重试', 'sync')) : !tracks ? `<div class="loading">${spinner}正在加载榜单</div>` : table(tracks)}`
  } else if (page.type === 'search') renderSearch()
  else if (page.type === 'library') {
    const sources = page.s === 'all' ? keys : [page.s]
    catalog = sources.flatMap((s) => (dirs[s]?.lists || []).map((item) => ({ ...item, s })))
    const errors = sources
      .filter((s) => directoryErrors[s])
      .map((s) =>
        notice(
          platforms[s] + ' · ' + directoryErrors[s],
          btn('account', '账号管理', 'user', 'alt', `data-s="${s}"`),
        ),
      )
      .join('')
    ui.innerHTML =
      heading(
        '我的歌单',
        `${catalog.length} 张歌单 · 打开后自动拉取最新曲目`,
        '<div class="tools">' +
          btn('openLink', '打开链接', '') +
          btn('sync', '刷新目录', 'sync') +
          '</div>',
      ) +
      (page.s === 'all' ? localShelf() : '') +
      tabs(true) +
      errors +
      (catalog.length
        ? `<div class="grid">${catalog.map((item, i) => `<button class="card" data-act="list" data-i="${i}">${badge(item.s)}<div><b class="clip">${esc(item.name)}</b><small>${item.count} 首 &nbsp; · &nbsp; ${item.editable ? '可回写' : '只读'}</small></div>${icon('chevron')}</button>`).join('')}</div>`
        : sources.some((s) => syncing[s])
          ? `<div class="loading">${spinner}正在获取歌单</div>`
          : empty(
              '在这里汇集三家的歌单',
              '选择音乐账号，扫码后即可读入个人歌单。',
              sources.map((s) => btn('account', platforms[s], s, 'alt', `data-s="${s}"`)).join(' '),
              'library',
            ))
  } else if (page.type === 'media') {
    const p = page,
      folders = p.snap?.folders || []
    selection = filteredSongs()
    ui.innerHTML =
      heading(
        '本地音乐',
        p.loading ? '正在读取本地曲库…' : folders.length + ' 个文件夹 · ' + sourceRows().length + ' 首',
        playAll(),
      ) +
      `<div class="strip folders">${btn('chooseFolder', '添加文件夹', 'plus', 'alt', p.loading ? 'disabled' : '')}${folders.length ? btn('rescan', '重新扫描', 'sync', 'alt', p.loading ? 'disabled' : '') : ''}
        ${folders.map((f, i) => `<span class="folder">${icon('local', 15)}<span class="clip">${esc(f.name)}</span>${ib('removeFolder', '从曲库移除', 'close', 'data-i="' + i + '"')}</span>`).join('')}</div>` +
      (p.error ? notice(p.error) : '') +
      (!p.loading ? scanSummary(p.snap?.scan) : '') +
      (folders.length
        ? libraryTools() + listTable()
        : p.loading
          ? ''
          : empty(
              '添加你的音乐文件夹',
              '读取本机音乐、封面和同名 LRC 歌词。可与在线歌曲一起播放。',
              '',
              'local',
            ))
  } else if (page.type === 'publicList') {
    const p = page
    selection = filteredSongs()
    ui.innerHTML =
      heading(
        p.item.name,
        platforms[p.s] + ' · 公开歌单' + (p.snap ? ' · ' + p.snap.songs.length + ' 首' : ''),
        playAll(),
      ) +
      (p.error
        ? notice(p.error, btn('refresh', '重试', 'sync'))
        : p.snap
          ? `<div class="publicMeta">${thumb({ cover: p.snap.cover })}<span>${esc(p.snap.creator || '公开歌单')}${p.snap.missing ? ' · 部分歌曲不可见' : ''}</span></div>` +
            libraryTools() +
            listTable()
          : '<div class="loading">' + spinner + '正在打开歌单</div>')
  } else if (page.type === 'list') {
    const snap = page.snap
    selection = filteredSongs()
    const changes = snap && (snap.plus || snap.minus) ? ` · 新增 ${snap.plus} / 移除 ${snap.minus}` : ''
    const summary = page.loading
      ? '正在拉取云端歌单…'
      : snap
        ? `${snap.songs.length} 首 · ${page.cached ? '本地快照' : '已同步'} ${date(snap.time)}${changes}`
        : '尚未同步'
    ui.innerHTML =
      heading(page.item.name, summary, playAll()) +
      libraryTools() +
      (page.error
        ? snap
          ? notice(page.error, btn('refresh', '重试', 'sync'))
          : empty('暂时无法加载歌单', page.error, btn('refresh', '重新加载', 'sync'))
        : '') +
      (snap?.missing ? notice('有 ' + snap.missing + ' 首下架或不可见曲目未返回') : '') +
      (snap ? listTable() : page.loading ? '<div class="loading">' + spinner + '正在同步</div>' : '')
  } else if (page.type === 'queue') {
    selection = queue
    ui.innerHTML =
      heading('播放队列', queue.length + ' 首 · 拖动歌曲调整顺序', playAll()) +
      (queue.length
        ? `<div class="strip">${btn('locate', '定位当前歌曲', 'equal')}${btn('toLocal', '存入本地歌单', 'library')}<div class="fill"></div>${btn('clearQueue', '清空队列', 'trash')}</div>`
        : '') +
      table(queue, '队列为空', '点播一首歌，或把歌曲加入下一首。', btn('home', '发现音乐', 'home'))
  } else if (['favorites', 'local', 'recent'].includes(page.type)) {
    const list = localLists.find((l) => l.id === page.id),
      isLocal = page.type === 'local',
      isRecent = page.type === 'recent'
    const title = isLocal ? list?.name : isRecent ? '最近播放' : '本地收藏'
    selection = filteredSongs()
    ui.innerHTML =
      heading(title, sourceRows().length + ' 首 · 仅保存在本机', playAll()) +
      libraryTools() +
      (sourceRows().length
        ? listTable()
        : empty(
            isRecent ? '还没有播放记录' : isLocal ? '这张歌单还是空的' : '还没有收藏',
            isRecent ? '播放过的歌曲将显示在这里。' : '在歌曲的更多菜单里管理本地歌单。',
            btn('home', '发现音乐', 'home'),
          ))
  } else if (page.type === 'collection') {
    selection = page.songs || []
    ui.innerHTML =
      heading(
        page.name,
        platforms[page.s] + ' · ' + (page.kind === 'album' ? '专辑' : '歌手'),
        playAll(),
      ) +
      (page.error
        ? notice(page.error, btn('refresh', '重试', 'sync'))
        : page.songs
          ? table(selection) +
            (page.moreError
              ? notice(page.moreError, btn('collectionMore', '重试加载', 'sync'))
              : page.hasMore
                ? '<div class="more">' +
                  btn(
                    'collectionMore',
                    page.loading ? '正在加载…' : '加载下一页',
                    '',
                    'alt',
                    page.loading ? 'disabled' : '',
                  ) +
                  '</div>'
                : '')
          : '<div class="loading">' + spinner + '正在加载</div>')
  } else if (page.type === 'status') ui.innerHTML = settings()
  else if (page.type === 'now') nowPlaying()
  if (picking) syncPicks()
}
function chartPicker() {
  const rows = chartOptions[page.s] || []
  if (!rows.length) return '<h2>热门单曲</h2>'
  const defId = { ne: '3778678', qq: '26', kg: '8888' }[page.s]
  const extras = rows.filter((v) => String(v.id) !== defId)
  const quickCount = extras.length <= 3 ? extras.length : 2
  const baseLabel = titles[page.s].replace(/^(网易云|QQ 音乐|酷狗)\s*/, '') || titles[page.s]
  const quick = [{ id: '', name: baseLabel }, ...extras.slice(0, quickCount)]
  const rest = extras.slice(quickCount)
  const current = page.chart || ''
  const pills =
    '<div class="chartPills">' +
    quick
      .map(
        (v) =>
          `<button data-act="chartPill" data-id="${esc(v.id)}" data-name="${esc(v.name)}" class="${String(v.id) === current ? 'selected' : ''}">${esc(v.name)}</button>`,
      )
      .join('') +
    '</div>'
  const more = rest.length
    ? `<select id="chartSelect" aria-label="更多榜单"><option value="">更多榜单</option>${rest
        .map(
          (v) =>
            `<option value="${esc(v.id)}" ${String(v.id) === current ? 'selected' : ''}>${esc(v.name)}</option>`,
        )
        .join('')}</select>`
    : ''
  return pills + more
}
const chartKey = () => page.s + ':' + (page.chart || '')
async function home(force = false) {
  const { s, chart } = page,
    key = chartKey(),
    g = ++generation
  if (force) delete charts[key]
  page.error = ''
  render()
  if (!chartOptions[s])
    call(s, 'charts')
      .then((rows) => {
        chartOptions[s] = rows
        if (g === generation && $('chartPicker')) $('chartPicker').innerHTML = chartPicker()
      })
      .catch(() => {})
  if (charts[key]) return
  try {
    const rows = await call(s, 'chart', { id: chart || '' })
    if (g === generation) charts[key] = rows
  } catch (e) {
    if (g === generation) page.error = String(e)
  }
  if (g === generation) render()
}
const categories = { song: '单曲', artist: '歌手', album: '专辑', playlist: '歌单', lyric: '歌词' }
function scanSummary(report) {
  if (!report) return ''
  const { unavailable, skipped, fallback } = report
  const summary = [
    unavailable && `${unavailable} 个文件夹暂时无法访问，已保留原记录`,
    skipped && `已跳过 ${skipped} 个无法读取的项目`,
    fallback && `${fallback} 首歌使用文件名作为标题`,
  ].filter(Boolean)
  return summary.length ? notice(summary.join('。')) : ''
}
async function openMedia(action = 'media', id = '') {
  picking = null
  const p = page
  if (p.loading && action !== 'media') return
  const g = ++generation
  p.loading = true
  p.error = ''
  render()
  try {
    const result =
      action === 'chooseFolder'
        ? await window.__TAURI__.core.invoke('choose_folder')
        : await call('local', action, { id })
    if (g !== generation || result == null) return
    p.snap = result
    if (action !== 'media') toast('曲库已更新 · ' + result.songs.length + ' 首')
  } catch (e) {
    if (g === generation) p.error = String(e)
  } finally {
    if (g === generation) {
      p.loading = false
      render()
    }
  }
}
function resultCards(rows) {
  return rows.length
    ? '<div class="grid hits">' +
        rows
          .map(
            (r, i) =>
              `<button class="card" data-act="hit" data-i="${i}">${thumb(r)}<div><b class="clip">${esc(r.name)}</b><small class="clip">${esc([platforms[r.source], r.creator || r.artist || r.alias, r.trackCount || r.songCount ? (r.trackCount || r.songCount) + ' 首' : ''].filter(Boolean).join(' · '))}</small></div>${icon('chevron')}</button>`,
          )
          .join('') +
        '</div>'
    : empty('暂无搜索结果', '请尝试其他关键词')
}
async function openPublic() {
  const p = page,
    g = ++generation
  p.loading = true
  p.error = ''
  render()
  try {
    const snap = await call(p.s, 'public_playlist', { id: p.id })
    if (g !== generation) return
    p.item.name = snap.name || p.item.name
    p.snap = snap
  } catch (e) {
    p.error = String(e)
  }
  p.loading = false
  if (g === generation) render()
}
function visit({ s, kind, id, name }) {
  if (kind === 'playlist')
    return go({ type: 'publicList', s, id, item: { id, s, name: name || '公开歌单', editable: false } })
  go({ type: 'collection', s, kind, id, name: name || categories[kind] })
}
async function openShare(text) {
  clearSuggest()
  modal(
    '打开音乐链接',
    `<div class="loading" id="linkProgress" role="status">${spinner}正在解析分享链接…</div>`,
  )
  const progress = $('linkProgress')
  const origin = page
  try {
    const target = await call('ne', 'link', { text, follow: true })
    if (!progress.isConnected || origin !== page) return
    if (target.kind === 'song') {
      const track = await call(target.s, 'track_detail', { id: target.id })
      if (!progress.isConnected || origin !== page) return
      hide()
      $('q').value = ''
      enqueue(track, 'play')
      if (page.type !== 'now') go({ type: 'now' })
    } else {
      hide()
      visit(target)
    }
  } catch (e) {
    if (progress.isConnected && origin === page) {
      hide()
      toast(String(e))
    }
  } finally {
    if (progress.isConnected) hide()
  }
}
function renderSearch() {
  const { adding, q, s, kind = 'song' } = page
  const cards = !['song', 'lyric'].includes(kind)
  const sources = s === 'all' ? keys : [s]
  selection = s === 'all' ? result.all || [] : result[s]?.songs || []
  const banner = adding
    ? notice('正在添加到《' + adding.name + '》', btn('cancelAdd', '取消添加', 'close'))
    : ''
  const errors = sources
    .filter((k) => result[k]?.error)
    .map((k) => notice(platforms[k] + ' · ' + result[k].error))
    .join('')
  const more = sources.some((k) => !result[k]?.done)
  ui.innerHTML =
    banner +
    heading(
      q || '搜索歌曲',
      q
        ? page.loading
          ? '正在搜索…'
          : '共 ' + selection.length + (cards ? ' 项 · ' + categories[kind] : ' 首 · 保留各平台版本')
        : '在上方搜索框输入歌名或歌手',
      cards ? '' : playAll(),
    ) +
    tabs(true) +
    (adding
      ? ''
      : `<nav class="kinds">${Object.entries(categories)
          .map(
            ([k, n]) =>
              `<button data-act="kind" data-kind="${k}" class="${k === kind ? 'selected' : ''}">${n}</button>`,
          )
          .join('')}</nav>`) +
    errors +
    (!q
      ? ''
      : page.loading && !selection.length
        ? '<div class="loading">' + spinner + '正在查询平台</div>'
        : (cards ? resultCards(selection) : table(selection, '暂无搜索结果', '可以试试歌名或歌手名')) +
          (more && selection.length
            ? `<div class="more">${btn('nextSearch', page.loading ? '正在加载…' : '加载下一页', '', 'alt', page.loading ? 'disabled' : '')}</div>`
            : ''))
}
async function search(more = false) {
  const g = ++generation,
    q = page.q
  if (!more) result = { all: [] }
  if (!q) {
    render()
    return
  }
  page.loading = true
  if (!more) render()
  else {
    const b = ui.querySelector('[data-act=nextSearch]')
    if (b) b.disabled = true
  }
  const sources = keys.filter((k) => !result[k]?.done && (!more || page.s === 'all' || page.s === k))
  const data = await Promise.all(
    sources.map(async (s) => {
      const n = (result[s]?.page || 0) + 1
      try {
        if (!page.kind || page.kind === 'song')
          return { s, n, rows: await call(s, 'search', { q, page: n }) }
        const data = await call(s, 'search_typed', { q, kind: page.kind, page: n })
        return { s, n, rows: data.items, done: !data.more }
      } catch (e) {
        return { s, error: String(e), rows: [] }
      }
    }),
  )
  if (g !== generation) return
  for (const { s, n, rows, error, done } of data) {
    const previous = result[s]?.songs || [],
      songs = distinct([...previous, ...rows])
    result[s] = {
      songs,
      error,
      page: n || result[s]?.page || 0,
      done: done || (!error && songs.length === previous.length),
    }
  }
  result.all = distinct([...result.all, ...merge(data.map((v) => v.rows))])
  page.loading = false
  render()
}
async function collection(more = false) {
  const p = page
  if (more && (p.loading || !p.hasMore)) return
  const g = ++generation
  p.error = p.moreError = ''
  p.loading = true
  render()
  try {
    if (!p.id) {
      const list =
        p.s === 'kg' ? [] : await call(p.s, 'suggest', { q: p.name.slice(0, 90) }).catch(() => [])
      const correct = list.find((v) => v.kind === p.kind && v.text === p.name && collectionId(p.s, v.id))
      if (g !== generation) return
      if (!correct) return go({ type: 'search', s: p.s, q: p.name.slice(0, 90) }, true)
      p.id = collectionId(p.s, correct.id)
    }
    const n = more ? p.n + 1 : 1
    const res = await call(p.s, 'collection', { id: String(p.id), kind: p.kind, page: n })
    if (g !== generation) return
    const before = more ? p.songs : []
    p.songs = distinct([...before, ...res.songs])
    p.hasMore = res.more && p.songs.length > before.length
    p.name = res.name || p.name
    p.n = n
  } catch (e) {
    if (g === generation) {
      if (more) p.moreError = String(e)
      else p.error = String(e)
    }
  } finally {
    if (g === generation) {
      p.loading = false
      render()
    }
  }
}

async function refreshDir(s, restore = false) {
  if (!accounts[s] || syncing[s]) return
  const a = accounts[s]
  syncing[s] = true
  sidebar()
  try {
    const data = await call(s, 'directory')
    if (a !== accounts[s]) return
    dirs[s] = data
    delete directoryErrors[s]
    log(
      s,
      restore ? '会话恢复' : '歌单目录',
      `${restore ? '已用保存的会话重新读取，' : ''}共 ${data.lists.length} 张歌单`,
    )
  } catch (e) {
    if (a !== accounts[s]) return
    directoryErrors[s] = String(e)
    log(s, restore ? '会话核验' : '歌单目录', String(e), false)
  } finally {
    if (a === accounts[s]) syncing[s] = false
    sidebar()
    if (['library', 'status'].includes(page.type)) render()
  }
}
async function openList() {
  const p = page,
    g = ++generation,
    s = p.s,
    id = p.item.id
  const scroll = main.scrollTop
  p.loading = true
  p.error = ''
  render()
  try {
    if (!p.snap) {
      p.snap = await call(s, 'cached', { id }).catch(() => null)
      if (g !== generation) return
      p.cached = true
      if (g === generation) render()
    }
    const data = await call(s, 'pull', { id })
    if (g !== generation) return
    p.snap = data
    p.cached = false
    p.item.count = data.songs.length
    const info = dirs[s]?.lists.find((x) => x.id === id)
    if (info) info.count = data.songs.length
    log(s, '云端拉取', `${p.item.name} · ${data.songs.length} 首，新增 ${data.plus}，移除 ${data.minus}`)
  } catch (e) {
    if (g === generation) {
      p.error = String(e)
      p.cached = true
      log(s, '云端拉取', p.error, false)
    }
  } finally {
    p.loading = false
    if (g === generation) {
      render()
      main.scrollTop = scroll
    }
  }
}
async function initAccount(s) {
  const epoch = accountEpoch[s]
  try {
    const saved = await call(s, 'account')
    if (epoch !== accountEpoch[s]) return
    if (saved) {
      accounts[s] = saved.account
      dirs[s] = saved.directory
      await refreshDir(s, true)
    }
  } catch (e) {
    if (epoch !== accountEpoch[s]) return
    directoryErrors[s] = String(e)
    log(s, '恢复失败', String(e), false)
  }
  sidebar()
}
function accountPanel(s) {
  if (!accounts[s] && !directoryErrors[s]) return qr(s)
  modal(
    platforms[s],
    `<div class="profile">${badge(s)}<div><b>${esc(accounts[s]?.nickname || platforms[s])}</b><p>${esc(directoryErrors[s] || `${dirs[s]?.lists?.length || 0} 张歌单 · 已在本机加密保存会话`)}</p></div></div>
 <p>退出会清除此平台在音桥的会话与歌单快照，保留本地收藏。云端歌单不会受影响。</p>
 <div class="actions">${btn('login', '重新扫码', 'login', 'alt', `data-s="${s}"`)}${btn('logout', '退出账号', '', 'danger', `data-s="${s}"`)}${btn('library', '查看歌单', 'library', 'solid', `data-s="${s}"`)}</div>`,
  )
}
async function qr(s, wx = false) {
  hide()
  const g = ++qrGeneration
  const name = wx ? '微信' : s === 'qq' ? 'QQ' : platforms[s]
  modal(
    '登录' + platforms[s],
    `<div class="qr">
 ${s === 'qq' ? btn('channel', wx ? '改用 QQ 扫码' : '改用微信扫码', 'sync', 'alt', `data-wx="${!wx}"`) : ''}
 <div id="qrcode">${spinner}</div><b id="qrstatus">正在获取二维码</b>
 <p>请用手机${name}扫码并确认授权。<br>登录状态由 Windows 加密保存在本机。</p>
 <div id="again"></div></div>`,
  )
  function fail(msg) {
    if (g !== qrGeneration) return
    $('qrstatus').textContent = msg
    $('qrcode').innerHTML = icon('login', 60)
    $('again').innerHTML = btn('retry', '刷新二维码', 'sync', 'alt', `data-s="${s}" data-wx="${wx}"`)
    log(s, '扫码登录', msg, false)
  }
  try {
    const { image, nonce } = await call(s, 'start', { wx })
    if (g !== qrGeneration) return call(s, 'cancel', { nonce }).catch(() => {})
    challenge = { s, nonce }
    const img = document.createElement('img')
    img.src = image
    img.alt = '登录二维码'
    $('qrcode').replaceChildren(img)
    $('qrstatus').textContent = '等待扫码'
    let failures = 0
    async function poll() {
      if (g !== qrGeneration) return
      try {
        const v = await call(s, 'poll', { nonce })
        if (g !== qrGeneration) {
          if (v.status === 'success') await initAccount(s)
          return
        }
        failures = 0
        if (v.status === 'success') {
          challenge = null
          hide()
          accountEpoch[s] = (accountEpoch[s] || 0) + 1
          if (accounts[s]?.uid !== v.account.uid) {
            clearPrivatePages(s)
            delete dirs[s]
          }
          syncing[s] = false
          accounts[s] = v.account
          delete directoryErrors[s]
          log(s, '扫码登录', '扫码授权完成，已加密保存会话')
          toast(platforms[s] + '已登录')
          refreshDir(s)
          go({ type: 'library', s })
          return
        }
        if (v.status === 'expired') return fail('二维码已失效')
        $('qrstatus').textContent = v.status === 'scanned' ? '已扫码，请在手机上确认' : '等待扫码'
      } catch (e) {
        if (g !== qrGeneration) return
        if (++failures >= 3) return fail(String(e))
        $('qrstatus').textContent = '网络波动，正在重试'
      }
      setTimeout(poll, 2200)
    }
    setTimeout(poll, 1500)
  } catch (e) {
    fail(String(e))
  }
}

function clearPrivatePages(s) {
  const privatePage = (p) =>
    (p.type === 'list' && p.s === s) || (s === 'ne' && p.adding && !p.adding.local)
  backStack = backStack.filter((p) => !privatePage(p))
  if (privatePage(page)) {
    picking = null
    page = { type: 'home', s }
  }
}
async function logout(s) {
  hide()
  await call(s, 'logout')
  accountEpoch[s] = (accountEpoch[s] || 0) + 1
  delete accounts[s]
  delete dirs[s]
  delete directoryErrors[s]
  delete syncing[s]
  history = history.filter((e) => e.s !== s)
  if (playing?.source === s) stop()
  queue = queue.filter((t) => t.source !== s)
  shuffleHistory = shuffleHistory.filter((k) => !k.startsWith(s + ':'))
  index = playing ? queue.findIndex((t) => same(t, playing)) : -1
  if (failedTrack?.source === s) dismissFailure()
  saveQueue()
  clearPrivatePages(s)
  if (page.type === 'home') home()
  else render()
  toast('已清除此平台的会话、快照和队列曲目')
}
let candidates = [],
  choice = null,
  editLists = [],
  pending = null,
  match = null,
  batch = null
const keyword = (t) => (t.title + ' ' + t.artist).trim().slice(0, 90)
function version(t) {
  return `${thumb(t)}<span class="clip">${esc(t.title)}${t.vip ? ' · VIP' : ''}<small>${esc(t.artist + ' · ' + t.album)}</small></span><small>${duration(t.ms / 1000)}</small>`
}
function closest(songs, t) {
  if (!t.ms) return -1
  let best = -1
  songs.forEach((v, i) => {
    if (v.ms && (best === -1 || Math.abs(v.ms - t.ms) < Math.abs(songs[best].ms - t.ms))) best = i
  })
  return best
}
async function matchVersions(track, preferred = null, alternate = false, q = keyword(track)) {
  stopPreview()
  const seq = ++addingSeq
  match = { track, preferred, alternate }
  candidates = []
  modal(
    alternate ? '在其他平台查找同名曲' : '在网易云匹配版本',
    `<p>原曲 · ${esc(track.title)} / ${esc(track.artist)} · ${duration(track.ms / 1000)}</p>
     ${preferred ? '<p>添加到《' + esc(preferred.name) + '》</p>' : ''}
     <form class="matchForm" id="matchForm"><input id="keywords" maxlength="90" required value="${esc(q)}">${btn('queryMatch', '搜索', 'search')}</form>
     <div id="matches" class="chooser">${spinner}</div>`,
  )
  const sources = alternate ? keys.filter((s) => s !== track.source) : ['ne']
  const data = await Promise.allSettled(sources.map((s) => call(s, 'search', { q })))
  if (seq !== addingSeq || !$('matches')) return
  candidates = distinct(merge(data.map((r) => r.value || [])))
  const best = closest(candidates, track)
  $('matches').innerHTML =
    data
      .filter((r) => r.status === 'rejected')
      .map((r) => notice(r.reason))
      .join('') +
    (candidates
      .map(
        (t, i) => `<div class="candidate ${i === best ? 'nearest' : ''}" data-i="${i}">
     <button data-act="candidate" title="${alternate ? '播放此版本' : '选择此版本'}">${badge(t.source)}${version(t)}</button>
     ${ib('preview', '试听 15 秒', 'play')}</div>`,
      )
      .join('') || '<p>没有找到可选版本，可修改关键词</p>')
  if (best >= 0)
    $('matches').insertAdjacentHTML(
      'beforebegin',
      '<p>已标出时长最接近的版本，点击右侧按钮可试听 15 秒</p>',
    )
}
let previewId = 0
async function audition(t, el) {
  const previous = preview
  stopPreview()
  if (!t || previous?.el === el) return
  const serial = ++previewId
  preview = { el, serial }
  el.innerHTML = icon('pause')
  try {
    await bridge.command('preview', { track: t, quality: 'standard', serial })
  } catch (e) {
    if (preview?.serial === serial) {
      stopPreview(false)
      toast(String(e))
    }
  }
}
async function showAdd(track, preferred = null) {
  if (preferred?.local) return addLocal(preferred.id, [track])
  if (!accounts.ne) return qr('ne')
  if (track.source !== 'ne') return matchVersions(track, preferred)
  ++addingSeq
  choice = track
  if (preferred) return prepare(preferred, track, true)
  editLists = (dirs.ne?.lists || []).filter((item) => item.editable)
  modal(
    '添加到网易云歌单',
    `<p>${esc(track.title)} · ${esc(track.artist)}</p>${chooseLists('chooseList')}`,
  )
}
function chooseLists(action) {
  return `<div class="chooser">${editLists.map((l, i) => `<button data-act="${action}" data-i="${i}">${icon('library')}<span class="clip">${esc(l.name)}</span><small>${l.count} 首</small></button>`).join('') || '没有可编辑的歌单。请刷新目录或先在网易云创建歌单。'}</div>`
}
function batchChooser() {
  if (!accounts.ne) return qr('ne')
  batch = { rows: selectedRows().slice() }
  editLists = (dirs.ne?.lists || []).filter(
    (item) => item.editable && !(page.type === 'list' && page.s === 'ne' && page.item.id === item.id),
  )
  modal(
    '选择网易云目标歌单',
    '<p>每批最多核对 20 首。每写入一首都会回读歌单，大歌单建议每次只勾选几首。</p>' +
      chooseLists('batchList'),
  )
}
async function prepareBatch(item, offset = 0) {
  stopPreview()
  const seq = ++addingSeq,
    rows = batch.rows,
    songs = rows.slice(offset, offset + 20)
  const job = (batch = { item, offset, uid: accounts.ne.uid, pairs: [], rows })
  modal(
    '匹配到《' + item.name + '》',
    `<div id="batchProgress">${spinner}正在匹配</div><div class="chooser" id="batchRows"></div><div class="actions" id="batchActions"></div>`,
  )
  for (const track of songs) {
    if (seq !== addingSeq) return
    let found = []
    try {
      found = track.source === 'ne' ? [track] : await call('ne', 'search', { q: keyword(track) })
    } catch {}
    if (seq !== addingSeq) return
    const i = job.pairs.push(found) - 1,
      best = closest(found, track)
    $('batchProgress').textContent = `已匹配 ${i + 1} / ${songs.length} 首 · 勾选核对过的版本`
    $('batchRows').insertAdjacentHTML(
      'beforeend',
      `<div class="batchRow" data-i="${i}">
        <input type="checkbox" id="check-${i}" ${found.length ? '' : 'disabled'}>
        <div><label for="check-${i}">${esc(track.title + ' · ' + track.artist)} ${duration(track.ms / 1000)}</label>
        <select aria-label="选择网易云版本" ${found.length ? '' : 'disabled'}>${found.map((v, j) => `<option value="${j}" ${j === best ? 'selected' : ''}>${esc(v.title + ' · ' + v.artist + ' · ' + (v.album || '未知专辑'))} · ${duration(v.ms / 1000)}${v.vip ? ' VIP' : ''}</option>`).join('') || '<option>未找到候选</option>'}</select></div>
        ${ib('batchPreview', '试听 15 秒', 'play', found.length ? '' : 'disabled')}
      </div>`,
    )
  }
  $('batchActions').innerHTML =
    (offset + songs.length < rows.length ? btn('batchNext', '跳到下一批', '') : '') +
    btn('batchConfirm', '确认写入勾选曲目', 'check', 'solid')
}
panel.addEventListener('change', (e) => {
  if (!e.target.matches('.batchRow select')) return
  const row = e.target.closest('.batchRow')
  row.querySelector('input').checked = false
  if (row.contains(preview?.el || null)) stopPreview()
})
async function confirmBatch() {
  const { item, pairs, uid, offset } = batch
  const checked = [...panel.querySelectorAll('.batchRow')].flatMap((el, i) =>
    el.querySelector('input').checked ? [pairs[i][+el.querySelector('select').value]] : [],
  )
  const rows = distinct(checked)
  if (!rows.length) return toast('请先勾选核对过的版本')
  stopPreview()
  busy = true
  let count = 0,
    existing = 0,
    error = ''
  modal('写入《' + item.name + '》', '<p id="batchProgress">正在核对歌单</p>')
  try {
    let snap = await call('ne', 'pull', { id: item.id })
    for (const t of rows) {
      if (snap.songs.some((x) => same(x, t))) {
        existing++
        continue
      }
      $('batchProgress').textContent = '正在写入 ' + t.title
      const result = await call('ne', 'apply', {
        id: item.id,
        edit: { revision: snap.revision, uid, song: t.id, add: true },
      })
      snap = result.snapshot
      if (result.changed) count++
      else existing++
      item.count = snap.songs.length
    }
  } catch (e) {
    error = '已暂停后续写入。' + String(e)
  } finally {
    busy = false
  }
  const duplicates = checked.length - rows.length
  const message =
    `已确认写入 ${count} 首。` +
    (existing ? `已在歌单内，跳过 ${existing} 首。` : '') +
    (duplicates ? `合并了 ${duplicates} 个重复选择。` : '') +
    error
  log('ne', '批量添加', message, !error)
  modal(
    '批量添加结果',
    `<p>${esc(message)}</p><div class="actions">${offset + pairs.length < batch.rows.length ? btn('batchNext', '下一批', '') : ''}${btn('close', '完成', 'check', 'solid')}</div>`,
  )
}

async function prepare(item, track, add) {
  const prev = page.type === 'list' && page.s === 'ne' && page.item.id === item.id ? page.snap : null
  const a = accounts.ne
  if (!a) return qr('ne')
  modal('确认歌单改动', `<div class="loading" id="preview">${spinner}正在核对歌单</div>`)
  const dest = $('preview')
  try {
    let snap = prev || (await call('ne', 'cached', { id: item.id }).catch(() => null))
    if (!dest.isConnected) return
    if (!snap || (!prev && add && snap.songs.some((t) => same(t, track))))
      snap = await call('ne', 'pull', { id: item.id })
    if (!dest.isConnected) return
    if (snap.songs.some((t) => same(t, track)) === add) {
      hide()
      toast(add ? '歌曲已经在这张歌单中' : '歌曲已被移除，请刷新')
      return
    }
    pending = { item, track, add, edit: { revision: snap.revision, song: track.id, uid: a.uid, add } }
    modal(
      add ? '确认添加歌曲' : '确认从歌单移除',
      `<div class="profile">${thumb(track)}<div><b>${esc(track.title)}</b><p>${esc(track.artist)}</p></div></div>
    <p>这将修改网易云音乐账号「${esc(a.nickname || a.uid)}」的云端歌单「${esc(item.name)}」。</p>
    <div class="notice">歌单曲目 &nbsp; ${snap.songs.length} 首 &nbsp; → &nbsp; ${snap.songs.length + (add ? 1 : -1)} 首</div>
    <div class="actions">${btn('close', '取消', '') + btn('confirm', add ? '确认写入' : '确认移除', 'check', add ? 'solid' : 'danger')}</div>`,
    )
  } catch (e) {
    if (dest.isConnected) {
      hide()
      toast(e)
    }
  }
}
async function applyEdit() {
  if (!pending || busy) return
  const { item, edit, add } = pending
  pending = null
  busy = true
  modal('同步至网易云音乐', `<div class="loading">${spinner}提交后将回读云端歌单</div>`)
  try {
    const { snapshot, changed } = await call('ne', 'apply', { id: item.id, edit })
    updateListCount(item, snapshot)
    const msg = changed
      ? '已回读确认' + (add ? '添加' : '移除') + ' 1 首'
      : '云端已是预期状态，未重复提交'
    log('ne', '云端回写', item.name + ' · ' + msg)
    toast(msg)
    backStack = backStack.filter((p) => !p.adding)
    $('q').value = ''
    picking = null
    page = { type: 'list', s: 'ne', item, snap: snapshot }
    generation++
    pagesize = 60
    main.scrollTop = 0
    render()
  } catch (e) {
    log('ne', '回写待核对', String(e), false)
    toast(e)
  } finally {
    busy = false
    hide()
  }
}

function paint(range) {
  range.style.setProperty('--value', (range.value / range.max) * 100 + '%')
}

let startedKey = '',
  lyricKey = '',
  lines = [],
  activeLine = -1,
  songLabel = ''
const transport = createTransport(bridge, {
  quality: () => $('quality').value,
  notice: toast,
  transition(t) {
    const i = queue.findIndex((row) => same(row, t))
    if (i < 0) {
      stop()
      return
    }
    failures.clear()
    dismissFailure()
    if (playing) shuffleHistory = [...shuffleHistory.slice(-99), keyOf(playing)]
    index = i
    playing = queue[i]
    savedPosition = 0
    savePosition()
    paintRows()
    if (page.type === 'now') nowPlaying()
  },
  update: player,
  progress: tick,
  started(t, m) {
    if (startedKey !== keyOf(t)) {
      startedKey = keyOf(t)
      recent = distinct([t, ...recent]).slice(0, 300)
      localSave('history', recent)
      log(
        t.source,
        '开始播放',
        t.title + ' · ' + (m.actual === 'local' ? m.format : quality[m.actual] || m.actual || m.format),
      )
    }
    if (same(failedTrack, t)) dismissFailure()
  },
  failed(reason, skip, restart) {
    const track = playing
    if (!track) return
    if (restart) {
      savedPosition = 0
      savePosition()
    }
    log(track.source, '播放失败', track.title + ' · ' + reason, false)
    failedTrack = track
    failures.add(keyOf(track))
    const next =
      skip && failures.size < 5
        ? queue.map((_, n) => (index + n + 1) % queue.length).find((i) => !failures.has(keyOf(queue[i])))
        : -1
    const advance = next >= 0
    if (/登录已过期|重新扫码|重新登录/.test(reason)) {
      directoryErrors[track.source] = reason
      sidebar()
    }
    $('failure').hidden = false
    $('failure').innerHTML =
      `<span class="clip" title="${esc(reason)}">${advance ? '已跳过' : '已暂停'}《${esc(track.title)}》 · ${esc(reason)}</span>
      ${btn('alternate', '查找其他版本', 'search')}${ib('dismiss', '关闭', 'close')}`
    if (advance) run(next, { continuing: true, advance: true })
  },
  ended() {
    failures.clear()
    log(playing.source, '播放结束', playing.title)
    step(1, true)
  },
})
const sound = soundPanel({
  $,
  modal,
  hide,
  toast,
  esc,
  btn,
  localRead,
  localSave,
  bridge,
  transport,
  playing: () => playing,
  savePosition,
  changed: player,
})
function dismissFailure() {
  $('failure').hidden = true
  failedTrack = null
}
function player() {
  const t = playing,
    loading = transport.loading,
    paused = transport.paused,
    meta = transport.info
  $('quality').disabled = t?.source === 'local'
  $('play').disabled = loading && paused
  $('play').innerHTML = loading ? spinner : icon(paused ? 'play' : 'pause', 18)
  $('play').title = loading ? '正在加载' : paused ? '播放' : '暂停'
  $('favCurrent').classList.toggle('liked', !!t && isFavorite(t))
  $('mode').innerHTML = icon(['mode', 'repeat', 'shuffle'][mode])
  $('mode').title = modes[mode]
  const attributes = transport.broken
    ? '点击播放重试'
    : meta
      ? [
          meta.actual === 'local' ? '' : quality[meta.actual] || meta.actual,
          meta.format?.toUpperCase(),
          meta.kbps ? meta.kbps + ' kbps' : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : loading
        ? '正在取流'
        : '已暂停'
  if (songLabel !== keyOf(t) || !$('song').childElementCount) {
    songLabel = keyOf(t)
    $('song').innerHTML = t
      ? `${thumb(t)}<div><b class="clip">${esc(t.title)}</b><small class="clip">${esc(t.artist)} · ${platforms[t.source]}</small><span class="spec"></span></div>`
      : `<span class="blank">${icon('disc', 27)}</span><div><b>尚未播放</b><small>选择一首歌曲开始聆听</small></div>`
  }
  if (t) {
    const spec = $('song').querySelector('.spec')
    spec.textContent = attributes
    const fx = sound.summary()
    spec.title = [attributes, fx ? '音效：' + fx : ''].filter(Boolean).join(' · ')
  }
  document.body.classList.toggle('playing', !!t && !paused && !loading)
  $('volumeIcon').innerHTML = icon(output.muted || !output.volume ? 'mute' : 'volume')
  $('volume').value = output.muted ? 0 : Math.round(output.volume * 100)
  paint($('volume'))
  if (!$('queueDrawer').hidden) renderDrawer()
  tick()
}
const elapsed = () =>
  transport.info || transport.loading || transport.broken ? transport.time : savedPosition
function tick() {
  const time = elapsed(),
    total = transport.duration || playing?.ms / 1000 || 0
  if (!dragging) {
    $('pos').textContent = duration(time)
    $('dur').textContent = duration(total)
    $('seek').value = total ? (time / total) * 1000 : 0
    $('seek').disabled = !total
    paint($('seek'))
  }
  if (failures.size && transport.played > 2) failures.clear()
  if (playing && transport.info && Math.abs(time - lastSave) >= 4) savePosition()
  if (page.type === 'now') highlight(time)
  if (overlayStatus.show) syncOverlay(time)
  if (
    sound.seconds &&
    queue.length > 1 &&
    mode !== 1 &&
    !transport.paused &&
    !transport.loading &&
    !transport.broken &&
    total > 0 &&
    total - time <= sound.seconds + 4 &&
    !transport.getPrepared()
  ) {
    const n =
      mode === 2
        ? (index + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length
        : (index + 1) % queue.length
    const next = queue[n]
    transport.preload(next, sound.fade(playing, next, false, mode))
  }
}
function stop() {
  dragging = false
  playing = null
  index = -1
  savedPosition = 0
  startedKey = ''
  failures.clear()
  transport.stop()
  paintRows()
  if (page.type === 'now') nowPlaying()
}
function run(i, { continuing = false, advance = false, previous = false, at = 0, paused = false } = {}) {
  if (!queue[i]) return
  if (!continuing) {
    failures.clear()
    dismissFailure()
  }
  if (
    playing &&
    startedKey === keyOf(playing) &&
    !same(queue[i], playing) &&
    !previous &&
    !failures.has(keyOf(playing))
  ) {
    shuffleHistory = [...shuffleHistory.slice(-99), keyOf(playing)]
  }
  const fade = continuing ? 0 : sound.fade(playing, queue[i], true, mode)
  stopPreview()
  dragging = false
  index = i
  playing = queue[i]
  savedPosition = at
  transport.open(playing, at, !paused, { advance, fade })
  savePosition()
  paintRows()
  if (page.type === 'now' && lyricKey !== keyOf(playing)) nowPlaying()
}
function step(inc, ended = false) {
  if (!queue.length) return toast('播放队列为空')
  let n = index < 0 ? 0 : (index + inc + queue.length) % queue.length
  if (mode === 1 && ended) {
    transport.seek(0)
    savePosition()
    return transport.resume({ advance: true })
  }
  if (mode === 2 && queue.length > 1) {
    if (inc < 0) {
      while (shuffleHistory.length) {
        const key = shuffleHistory.pop(),
          prev = queue.findIndex((t) => keyOf(t) === key)
        if (prev >= 0 && prev !== index) return run(prev, { previous: true })
      }
    } else n = (index + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length
  }
  run(n, { advance: inc > 0 })
}
function replaceQueue(rows, advance = true) {
  const changed = page.type === 'queue'
  queue = distinct(rows)
  shuffleHistory = []
  localSave('queue', { songs: queue })
  if (changed) render()
  run(0, { previous: true, advance })
}
function enqueue(t, where) {
  if (!t) return
  let pos = queue.findIndex((v) => same(v, t))
  if (where === 'play') {
    if (pos < 0) {
      pos = queue.push(t) - 1
      localSave('queue', { songs: queue })
      if (page.type === 'queue') render()
    }
    return run(pos)
  }
  if (same(playing, t)) return toast('这首歌正在播放')
  if (pos >= 0) {
    queue.splice(pos, 1)
    if (pos < index) index--
  }
  if (where === 'next') queue.splice(index + 1, 0, t)
  else queue.push(t)
  saveQueue()
  if (page.type === 'queue') render()
  toast(where === 'next' ? '已设为下一首' : '已添加到队尾')
}
function removeQueue(i) {
  if (!queue[i]) return
  const current = i === index,
    paused = transport.paused
  queue.splice(i, 1)
  if (current) {
    stop()
    if (queue.length) run(i % queue.length, { paused })
  } else if (i < index) index--
  saveQueue()
  if (page.type === 'queue') render()
  else paintRows()
}
function resume() {
  if (transport.loading) return
  if (!playing) {
    if (queue.length) return run(0)
    if (selection.length && selection[0].title !== undefined) return replaceQueue(selection)
    return toast('请先选择一首歌')
  }
  if (!transport.info || transport.broken) return run(index, { at: elapsed() })
  transport.resume()
}
function pause() {
  transport.pause()
  savePosition()
}
function seek(seconds) {
  if (!playing) return
  if (!transport.info && !transport.loading) {
    savedPosition = Math.min(Math.max(seconds, 0), playing.ms / 1000)
    tick()
  } else transport.seek(seconds)
  savePosition()
}
const slider = $('seek')
slider.oninput = () => {
  dragging = true
  $('pos').textContent = duration(
    ((transport.duration || playing?.ms / 1000 || 0) * slider.value) / 1000,
  )
  paint(slider)
}
slider.onchange = () => {
  dragging = false
  seek(((transport.duration || playing?.ms / 1000 || 0) * slider.value) / 1000)
}
slider.onpointercancel = slider.onblur = () => {
  dragging = false
  tick()
}
slider.onpointermove = (e) => {
  const total = transport.duration || playing?.ms / 1000 || 0
  const tip = $('seekTip')
  if (!total || slider.disabled) {
    tip.hidden = true
    return
  }
  const r = slider.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1)))
  tip.textContent = duration(total * ratio)
  tip.style.left = ratio * 100 + '%'
  tip.hidden = false
}
slider.onpointerleave = () => {
  $('seekTip').hidden = true
}
function volume(v) {
  output.volume = Math.max(0, Math.min(1, v))
  output.muted = false
  save('volume', output.volume)
  nativeVolume()
  player()
}
$('volume').oninput = () => volume($('volume').value / 100)
for (const el of [$('volume'), $('volumeIcon')]) {
  el.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      volume(output.volume + (e.deltaY < 0 ? 0.05 : -0.05))
    },
    { passive: false },
  )
}
$('quality').onchange = () => {
  save('quality', $('quality').value)
  if (playing && playing.source !== 'local') run(index, { at: elapsed(), paused: transport.paused })
}
function nativeVolume() {
  bridge.command('volume', { value: output.muted ? 0 : output.volume }).catch(toast)
}
function favorite(t) {
  if (!t) return
  if (isFavorite(t)) favorites = favorites.filter((x) => !same(x, t))
  else favorites.unshift(t)
  localSave('favorites', favorites)
  paintRows()
  if (page.type === 'favorites') render()
  player()
}
let followTimer,
  readingLyrics = false
let lyricRequest,
  overlayStatus = { show: false, locked: false },
  overlayKey = '',
  overlayLine = '',
  overlayView = null
function songLyrics(t) {
  const key = keyOf(t)
  if (lyricRequest?.key !== key) {
    const task = call(t.source, 'lyrics', { id: t.id })
      .then(lyricView)
      .catch((e) => {
        if (lyricRequest?.key === key) lyricRequest = null
        throw e
      })
    lyricRequest = { key, task }
  }
  return lyricRequest.task
}
function overlay(action, data = null) {
  return window.__TAURI__.core.invoke('overlay', { action, data }).catch(toast)
}
function syncOverlay(time) {
  if (!overlayStatus.show) return
  const key = keyOf(playing)
  if (key !== overlayKey) {
    overlayKey = key
    overlayView = null
    if (playing)
      songLyrics(playing)
        .then((v) => {
          if (key === overlayKey) {
            overlayView = v
            syncOverlay(elapsed())
          }
        })
        .catch(() => {})
  }
  const line = overlayView?.lines.findLast((l) => l.time <= time)
  const data = {
    text: line?.text || overlayView?.text?.split('\n')[0] || playing?.title || '音桥',
    translation: line?.translation || (!line ? playing?.artist : '') || '',
    paused: transport.paused,
  }
  const label = JSON.stringify(data)
  if (overlayLine !== label) {
    overlayLine = label
    overlay('state', data)
  }
}
async function nativeControls() {
  await Promise.all([
    bridge.listen('app:quit', async () => {
      sound.flush()
      if (playing) savePosition()
      await Promise.allSettled([...writes.values()])
      await window.__TAURI__.core.invoke('finish_exit')
    }),
    bridge.listen('audio:preview', ({ payload }) => {
      if (!preview || (payload.serial && preview.serial !== payload.serial)) return
      stopPreview(false)
      if (payload.message) toast(payload.message)
    }),
    bridge.listen('audio:control', ({ payload: p }) => {
      if (p.action === 'seek') seek(p.time)
      else if (p.action === 'resume') resume()
      else if (p.action === 'pause') pause()
      else if (['play', 'prev', 'next'].includes(p.action)) $(p.action).click()
    }),
    bridge.listen('lyrics:status', ({ payload: p }) => {
      overlayStatus = p
      overlayLine = ''
      $('desktopLyric').classList.toggle('on', p.show)
      $('desktopLyric').title = p.locked ? '解锁桌面歌词' : p.show ? '关闭桌面歌词' : '桌面歌词'
      syncOverlay(elapsed())
    }),
  ])
}
function centerLyric(dest) {
  const el = dest?.children[activeLine]
  if (!el || readingLyrics) return
  dest.scrollTo({
    top: el.offsetTop - dest.clientHeight / 2 + el.offsetHeight / 2,
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  })
}
function holdLyrics(e) {
  const dest = e.currentTarget
  readingLyrics = true
  clearTimeout(followTimer)
  followTimer = setTimeout(() => {
    readingLyrics = false
    if (dest.isConnected) centerLyric(dest)
  }, 5000)
}
function highlight(time) {
  const dest = $('lyrics')
  if (!dest || !lines.length) return
  const i = lines.findLastIndex((l) => l.time <= time)
  if (i === activeLine) return
  dest.querySelector('.sung')?.classList.remove('sung')
  activeLine = i
  dest.children[i]?.classList.add('sung')
  centerLyric(dest)
}
async function nowPlaying() {
  clearTimeout(followTimer)
  readingLyrics = false
  const t = playing
  lyricKey = keyOf(t)
  lines = []
  activeLine = -1
  if (!t) {
    ui.innerHTML = empty('尚未播放', '点播歌曲后可在这里查看歌词')
    return
  }
  const ambientSrc = coverUrl(t, 500)
  const ambient = ambientSrc
    ? `<img class="ambient" referrerpolicy="no-referrer" src="${esc(ambientSrc)}" alt="" aria-hidden="true">`
    : '<span class="ambient fallback" aria-hidden="true"></span>'
  ui.innerHTML =
    heading('正在播放', platforms[t.source], btn('locate', '查看队列', 'queue')) +
    `<div class="detail"><div><div class="detailCover">${ambient}${thumb(t, 500)}</div><h2>${esc(t.title)}</h2><p><button data-act="playingArtist">${esc(t.artist)}</button></p>
    <p><button data-act="playingAlbum">${esc(t.album || '未知专辑')}</button> · ${duration(t.ms / 1000)}</p></div>
    <div id="lyrics">${spinner}正在加载歌词</div></div>`
  const dest = $('lyrics')
  try {
    const view = await songLyrics(t)
    if (!dest.isConnected || !same(playing, t)) return
    lines = view.lines
    const timed = lines
      .map(
        (l, i) =>
          `<button data-act="line" data-i="${i}"><span>${esc(l.text)}</span>${l.translation ? '<small>' + esc(l.translation) + '</small>' : ''}</button>`,
      )
      .join('')
    dest.innerHTML = timed + (view.text ? '<p>' + esc(view.text) + '</p>' : '') || '暂无歌词'
    for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown'])
      dest.addEventListener(event, holdLyrics, { passive: true })
    highlight(elapsed())
  } catch (e) {
    if (dest.isConnected) dest.textContent = '歌词暂不可用 · ' + String(e)
  }
}

let suggestGeneration = 0,
  suggestTimer,
  hints = [],
  hintIndex = -1,
  menuTrack = null,
  importRows = [],
  exportRows = [],
  exportTitle = ''
const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
let theme = load('theme', 'auto')
function applyTheme() {
  document.documentElement.classList.toggle(
    'dark',
    theme === 'dark' || (theme === 'auto' && systemDark.matches),
  )
}
systemDark.onchange = applyTheme
function clearSuggest() {
  ++suggestGeneration
  clearTimeout(suggestTimer)
  hintIndex = -1
  $('suggestions').hidden = true
}
function paintHintFocus() {
  const buttons = $('suggestions').querySelectorAll('[data-act=hint]')
  buttons.forEach((b, i) => b.classList.toggle('active', i === hintIndex))
  if (hintIndex >= 0) buttons[hintIndex]?.scrollIntoView({ block: 'nearest' })
}
function showSuggestions(list) {
  hints = list
  hintIndex = -1
  $('suggestions').innerHTML =
    hints
      .map(
        (v, i) =>
          `<button data-act="hint" data-i="${i}">${icon(v.history ? 'clock' : 'search', 15)}<span class="clip">${esc(v.text)}</span><small>${{ artist: '歌手', album: '专辑', song: '单曲' }[v.kind] || ''}</small></button>`,
      )
      .join('') + (list[0]?.history ? btn('forget', '清空搜索历史', 'trash') : '')
  $('suggestions').hidden = !list.length
}
function suggest() {
  clearSuggest()
  const q = $('q').value.trim(),
    g = suggestGeneration
  if (/https?:\/\//i.test(q)) {
    call('ne', 'link', { text: q })
      .then((v) => {
        if (g === suggestGeneration)
          showSuggestions([
            {
              share: q,
              text: '识别到' + platforms[v.s] + (categories[v.kind] || '链接') + ' · 回车直达',
            },
          ])
      })
      .catch(() => {})
    return
  }
  if (!q) return showSuggestions(searchHistory.map((text) => ({ text, history: true })))
  const s = keys.includes(page.s) ? page.s : 'ne'
  suggestTimer = setTimeout(async () => {
    try {
      const rows = await call(s, 'suggest', { q })
      if (g === suggestGeneration && document.activeElement === $('q'))
        showSuggestions(rows.slice(0, 8).map((v) => ({ ...v, s })))
    } catch {}
  }, 320)
}
function submitSearch(q) {
  if (/https?:\/\//i.test(q)) {
    $('q').blur()
    return openShare(q)
  }
  q = q.trim().slice(0, 90)
  if (!q) return
  searchHistory = [q, ...searchHistory.filter((v) => v !== q)].slice(0, 10)
  save('searchHistory', searchHistory)
  const adding = page.adding
  go({ type: 'search', s: adding ? page.s : 'all', q, adding })
  $('q').blur()
}
$('q').oninput = suggest
$('q').onfocus = () => {
  if (!$('q').value) suggest()
}
$('q').onkeydown = (e) => {
  if (e.isComposing) return
  if (e.key === 'Escape' && !$('suggestions').hidden) {
    e.stopPropagation()
    return clearSuggest()
  }
  if ($('suggestions').hidden || !hints.length) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    hintIndex =
      e.key === 'ArrowDown'
        ? (hintIndex + 1) % hints.length
        : (hintIndex <= 0 ? hints.length : hintIndex) - 1
    paintHintFocus()
  } else if (e.key === 'Enter' && hintIndex >= 0 && hints[hintIndex]) {
    e.preventDefault()
    const picked = hints[hintIndex]
    clearSuggest()
    if (picked.share) return openShare(picked.share)
    if (!page.adding && collectionId(picked.s, picked.id) && ['artist', 'album'].includes(picked.kind))
      return go({ type: 'collection', s: picked.s, kind: picked.kind, id: picked.id, name: picked.text })
    return submitSearch(picked.text)
  }
}
$('find').onsubmit = (e) => {
  e.preventDefault()
  submitSearch($('q').value)
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#find,#suggestions')) clearSuggest()
})
function trackMenu(t, anchor = null) {
  menuTrack = t
  modal(
    t.title,
    `<p class="popSub">${esc(t.artist + (t.album ? ' · ' + t.album : ''))}</p>
    <div class="popList">
      ${btn('insert', '下一首插播', 'add', '')}${btn('append', '添加到队尾', 'queue', '')}
      ${btn('replace', '替换队列并播放', 'play', '')}${btn('locate', '定位当前播放', 'equal', '')}
      <hr>
      ${btn('localOne', '添加到本地歌单', 'library', '')}${btn('cloudOne', '添加到网易云歌单', 'plus', '')}
      <hr>
      ${btn('findOther', '查找其他版本', 'search', '')}${btn('singer', '查看歌手', 'user', '')}
      ${btn('album', '查看专辑', 'disc', '')}${btn('copy', '复制歌名和歌手', 'note', '')}
    </div>`,
  )
  panel.classList.add('contextPopover')
  panel.style.margin = '0'
  const r = panel.getBoundingClientRect()
  const vw = window.innerWidth,
    vh = window.innerHeight
  let x = anchor ? (anchor.rightAlign ? anchor.x - r.width : anchor.x) : (vw - r.width) / 2
  let y = anchor ? anchor.y : (vh - r.height) / 2
  x = Math.max(10, Math.min(x, vw - r.width - 10))
  y = Math.max(10, Math.min(y, vh - r.height - 10))
  panel.style.left = Math.round(x) + 'px'
  panel.style.top = Math.round(y) + 'px'
}
function closeDrawer() {
  if ($('queueDrawer').hidden) return
  $('queueDrawer').hidden = true
  $('drawerBackdrop').hidden = true
  $('queue').classList.remove('on')
}
function renderDrawer() {
  const drawer = $('queueDrawer')
  drawer.innerHTML = `<div class="drawerHead">
      <div><b>播放队列</b><small>${queue.length} 首 · 拖动调整顺序</small></div>
      <div class="drawerTools">
        ${queue.length ? ib('drawerLocate', '定位当前歌曲', 'equal') + ib('clearQueue', '清空队列', 'trash') : ''}
        ${btn('queue', '整页', '', 'alt')}
        ${ib('closeDrawer', '关闭', 'close')}
      </div>
    </div>
    <div class="drawerList">${
      queue.length
        ? queue
            .map(
              (
                t,
                i,
              ) => `<div class="qItem ${i === index ? 'current' : ''}" draggable="true" data-qi="${i}">
          <button class="qPlay" data-act="drawerPlay" data-qi="${i}">
            <span>${i === index ? icon('equal', 14) : String(i + 1).padStart(2, '0')}</span>
            <span class="qMeta"><b class="clip">${esc(t.title)}</b><small class="clip">${esc(t.artist)} · ${platforms[t.source]}</small></span>
          </button>
          <span class="qLen">${duration(t.ms / 1000)}</span>
          ${ib('drawerRemove', '从队列移除', 'minus', 'data-qi="' + i + '"')}
        </div>`,
            )
            .join('')
        : empty('队列为空', '点播一首歌，或把歌曲加入下一首。', '', 'queue')
    }</div>`
}
function toggleQueueDrawer() {
  if (!$('queueDrawer').hidden) return closeDrawer()
  renderDrawer()
  $('queueDrawer').hidden = false
  $('drawerBackdrop').hidden = false
  $('queue').classList.add('on')
  $('queueDrawer').querySelector('.current')?.scrollIntoView({ block: 'center' })
}
$('drawerBackdrop').addEventListener('click', closeDrawer)
function collectionId(source, value) {
  const id = String(value ?? '').trim()
  if (source === 'qq') return /^[a-zA-Z0-9_-]+$/.test(id) && id !== '0' ? id : ''
  return /^[1-9]\d*$/.test(id) ? id : ''
}
function openCollection(t, kind) {
  const album = kind === 'album',
    name = album ? t.album : t.artist?.split(' / ')[0]
  if (!name) return toast('暂无相关信息')
  if (t.source === 'local') return go({ type: 'search', s: 'all', q: name.slice(0, 90) })
  const id = collectionId(t.source, album ? t.collection : t.singer)
  if (t.source === 'kg' && !id) return go({ type: 'search', s: t.source, q: name.slice(0, 90) })
  go({ type: 'collection', name, s: t.source, kind, id })
}
let removal = null
function askRemovePicked() {
  const rows = selectedRows()
  if (!rows.length) return
  const cloud = canRemoveCloud()
  if (!cloud && !['favorites', 'local'].includes(page.type)) return
  const name = ui.querySelector('h1').textContent
  const action = page.type === 'favorites' ? '取消收藏' : '移除'
  removal = { page, rows, cloud, uid: accounts.ne?.uid, snapshot: page.snap, stop: false }
  const warning = cloud
    ? `将修改网易云账号「${esc(accounts.ne.nickname)}」的云端歌单。逐首提交并核对，已完成的改动无法撤回。`
    : '仅更改当前列表，保留其他歌单、播放队列和磁盘文件。'
  modal(
    '确认' + action + ' ' + rows.length + ' 首',
    `<p>从《${esc(name)}》${action}以下曲目</p>
    <div class="removeSummary" tabindex="0">${rows
      .map((t) => `<div>${esc(t.title)} · ${esc(t.artist)} · ${esc(platforms[t.source])}</div>`)
      .join('')}</div>
    <p>${warning}</p><div class="actions">${btn('close', '取消', '')}${btn('confirmRemovePicked', cloud ? '确认从云端移除' : '确认' + action, 'trash', 'danger')}</div>`,
  )
}
async function removePicked() {
  const job = removal
  if (!job || job.page !== page || !picking) return
  if (job.cloud) return removeCloud(job)
  if (page.type === 'local') {
    const { lists } = editLocalLists(localLists, job.rows, { from: page.id })
    await commitLibrary('playlists', lists)
  } else if (page.type === 'favorites') {
    const keys = new Set(job.rows.map(keyOf))
    await commitLibrary(
      'favorites',
      favorites.filter((t) => !keys.has(keyOf(t))),
    )
    player()
  } else return
  picking = null
  render()
  toast((page.type === 'favorites' ? '已取消收藏 ' : '已移除 ') + job.rows.length + ' 首')
}
function updateListCount(item, snapshot) {
  item.count = snapshot.songs.length
  const entry = dirs.ne?.lists?.find((l) => l.id === item.id)
  if (entry) entry.count = item.count
}
async function removeCloud(job) {
  if (
    !canRemoveCloud() ||
    accounts.ne.uid !== job.uid ||
    job.snapshot !== page.snap ||
    job.rows.some((t) => t.source !== 'ne')
  )
    return toast('歌单或账号已变化，请重新同步')
  const { item } = page
  let done = 0,
    changed = 0,
    error = ''
  busy = true
  modal(
    '正在从网易云移除',
    `<p id="removeProgress" role="status"></p>
    <div class="actions">${btn('stopRemoving', '停止后续移除', '')}</div>`,
  )
  panel.querySelector('[data-act=close]').disabled = true
  try {
    for (const t of job.rows) {
      if (job.stop) break
      $('removeProgress').textContent = `正在核对 ${done + 1} / ${job.rows.length} · ${t.title}`
      const result = await call('ne', 'apply', {
        id: item.id,
        edit: { revision: page.snap.revision, uid: job.uid, song: t.id, add: false },
      })
      page.snap = result.snapshot
      updateListCount(item, page.snap)
      done++
      if (result.changed) changed++
    }
  } catch (e) {
    error = String(e)
    page.cached = true
    page.error = '批量移除中断，请重新同步歌单后核对结果。'
  } finally {
    busy = false
    removal = null
  }
  const remaining = job.rows.length - done
  const message =
    `已确认移除 ${changed} 首。` +
    (done > changed ? `云端已移除 ${done - changed} 首。` : '') +
    (remaining ? `已停止，剩余 ${remaining} 首未确认。` : '') +
    (error ? error + ' 请同步歌单核对结果。' : '')
  log('ne', '批量移除', item.name + ' · ' + message, !error)
  if (!remaining || !page.snap.songs.length) picking = null
  render()
  modal(
    '批量移除结果',
    `<p>${esc(message)}</p><div class="actions">${btn('close', '完成', 'check')}${error ? btn('resync', '同步歌单', 'sync', 'solid') : ''}</div>`,
  )
}
function morePicked() {
  const option = (act, label, ico) =>
    `<button data-act="${act}">${icon(ico)}<span>${label}</span>${icon('chevron', 16)}</button>`
  modal(
    '已选 ' + picking.keys.size + ' 首',
    `<div class="chooser">
      ${page.type !== 'favorites' ? option('favoritePicked', '收藏到本地', 'heart') : ''}
      ${option('batch', '匹配到网易云歌单', 'sync')}
      ${option('export', '导出所选曲目', 'download')}
    </div>`,
  )
}
function queuePicked() {
  const before = queue.length
  queue = distinct([...queue, ...selectedRows()])
  const added = queue.length - before
  if (added) saveQueue()
  toast(added ? '已加入队尾 ' + added + ' 首' : '所选曲目都已在队列中')
}
async function commitLibrary(key, next) {
  if (unavailable.has(key)) throw Error('无法读取原有数据，请检查磁盘并重启音桥')
  busy = true
  try {
    await localSave(key, next)
    if (key === 'playlists') localLists = next
    else favorites = next
  } finally {
    busy = false
  }
  hide()
}
async function favoritePicked() {
  const next = distinct([...favorites, ...selectedRows()])
  const added = next.length - favorites.length
  await commitLibrary('favorites', next)
  paintRows()
  player()
  toast(added ? '已收藏 ' + added + ' 首' : '所选曲目都已收藏')
}
function localChooser(rows, move = false) {
  importRows = rows.slice()
  const choices = localLists
    .map((l, i) =>
      page.type === 'local' && l.id === page.id
        ? ''
        : `<button data-act="${move ? 'moveChoose' : 'localChoose'}" data-i="${i}">${icon('library')}<span class="clip">${esc(l.name)}</span><small>${l.songs.length} 首</small></button>`,
    )
    .join('')
  modal(
    move ? '移动到本地歌单' : '存入本地歌单',
    `<p>已选择 ${rows.length} 首，自动跳过重复曲目。</p>
    <div class="chooser">${choices}</div>
    <div class="actions">${btn(move ? 'createMove' : 'createFrom', '新建歌单', 'plus', 'solid')}</div>`,
  )
}
async function addLocal(id, tracks) {
  const { lists, added } = editLocalLists(localLists, tracks, { to: id })
  const list = lists.find((l) => l.id === id)
  await commitLibrary('playlists', lists)
  if (page.type === 'local' || page.type === 'library') render()
  toast('已向《' + list.name + '》添加 ' + added + ' 首')
}
function confirmMove(i) {
  const target = localLists[i]
  const source = localLists.find((l) => l.id === page.id)
  const existing = new Set(target.songs.map(keyOf))
  const skipped = importRows.filter((t) => existing.has(keyOf(t))).length
  modal(
    '确认移动',
    `<p>将从《${esc(source.name)}》移除所选的 ${importRows.length} 首，移至《${esc(target.name)}》。${skipped ? '其中 ' + skipped + ' 首已在目标歌单内，将只保留一份。' : ''}</p>
    <div class="actions">${btn('close', '取消', '')}${btn('confirmMove', '确认移动', 'check', 'solid', 'data-i="' + i + '"')}</div>`,
  )
}
async function movePicked(target, create = false) {
  const { lists } = editLocalLists(create ? [target, ...localLists] : localLists, importRows, {
    from: page.id,
    to: target.id,
  })
  await commitLibrary('playlists', lists)
  picking = null
  render()
  toast('已移动 ' + importRows.length + ' 首到《' + target.name + '》')
}
function listName(rename = false, move = false) {
  const name = rename ? localLists.find((l) => l.id === page.id)?.name : ''
  modal(
    rename ? '重命名本地歌单' : move ? '新建歌单并移动' : '新建本地歌单',
    `<form id="nameForm" data-rename="${rename}" data-move="${move}">${move ? '<p>将从当前歌单移除所选的 ' + importRows.length + ' 首，并移至新歌单。</p>' : ''}<input required maxlength="64" id="listName" placeholder="歌单名称" value="${esc(name)}"><div class="actions">${btn('saveName', move ? '创建并移动' : '保存', 'check', 'solid')}</div></form>`,
  )
  $('listName').focus()
}
panel.addEventListener('submit', async (e) => {
  e.preventDefault()
  if (busy) return
  if (e.target.id === 'matchForm')
    return matchVersions(match.track, match.preferred, match.alternate, $('keywords').value.trim())
  if (e.target.id !== 'nameForm') return
  const name = $('listName').value.trim()
  if (!name) return toast('请输入歌单名称')
  try {
    if (e.target.dataset.move === 'true')
      return await movePicked({ id: crypto.randomUUID(), name, songs: [] }, true)
    const rename = e.target.dataset.rename === 'true'
    const list = rename
      ? { ...localLists.find((l) => l.id === page.id), name }
      : { id: crypto.randomUUID(), name, songs: distinct(importRows) }
    const next = rename ? localLists.map((l) => (l.id === list.id ? list : l)) : [list, ...localLists]
    await commitLibrary('playlists', next)
    go({ type: 'local', id: list.id })
  } catch (err) {
    toast(String(err))
  }
})
$('importFile').onchange = async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  try {
    if (file.size > 32 * 1024 * 1024) throw Error('文件过大，请分批导入')
    const list = decodeList(await file.text(), file.name)
    importRows = list.songs
    if (importRows.some((t) => t.source === 'local')) {
      const known = new Map((await call('local', 'media')).songs.map((t) => [t.id, t]))
      importRows = importRows.map((t) => (t.source === 'local' ? known.get(t.id) : t)).filter(Boolean)
      if (!importRows.length) throw Error('没有可导入的本地曲目，请先添加原音乐文件夹')
    }
    listName()
    $('listName').value = list.name
    $('nameForm').insertAdjacentHTML(
      'afterbegin',
      `<p>将导入 ${importRows.length} 首曲目${list.songs.length > importRows.length ? '，本机未找到 ' + (list.songs.length - importRows.length) + ' 首' : ''}</p>`,
    )
  } catch (err) {
    toast(err instanceof SyntaxError ? '文件格式不正确' : err.message)
  }
}
function exportList(format) {
  const content = encodeList(exportTitle, exportRows, format)
  const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.download = (exportTitle.replace(/[<>:"/\\|?*]/g, '_') || '音桥') + '.' + format
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
  hide()
  toast('已开始导出 ' + a.download + ' · ' + exportRows.length + ' 首')
}
let dragIndex = -1,
  dropAfter = false
function clearDropMarks(root = document) {
  for (const el of root.querySelectorAll('.dropBefore,.dropAfter'))
    el.classList.remove('dropBefore', 'dropAfter')
}
function reorderQueue(from, to, after) {
  if (from < 0 || !queue[from]) return
  let target = after ? to + 1 : to
  if (from < target) target--
  if (from === target) return
  queue.splice(target, 0, ...queue.splice(from, 1))
  index = queue.findIndex((t) => same(t, playing))
  saveQueue()
  if (page.type === 'queue') render()
}
ui.addEventListener('click', (e) => {
  if (!picking) return
  const input = e.target
  if (input.id === 'pickAll') picking.all(selection, input.checked)
  else if (input.matches('.pickRow input')) {
    picking.toggle(selection, +input.closest('.pickRow').dataset.i, input.checked, e.shiftKey)
  } else return
  syncPicks()
})
ui.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.songrow')
  if (picking || !row || window.getSelection()?.toString()) return
  e.preventDefault()
  trackMenu(selection[+row.dataset.i], { x: e.clientX, y: e.clientY })
})
ui.addEventListener('dblclick', (e) => {
  const row = e.target.closest('.songrow')
  if (picking || !row || e.target.closest('button') || window.getSelection()?.toString()) return
  const t = selection[+row.dataset.i]
  if (t) playFromRow(t, +row.dataset.i)
})
ui.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.songrow')
  if (!row || page.type !== 'queue') return
  dragIndex = +row.dataset.i
  e.dataTransfer.setData('text/plain', String(dragIndex))
  e.dataTransfer.effectAllowed = 'move'
})
ui.addEventListener('dragend', () => {
  dragIndex = -1
  clearDropMarks(ui)
})
ui.addEventListener('dragover', (e) => {
  const row = e.target.closest('.songrow')
  if (dragIndex < 0 || !row || page.type !== 'queue') return
  e.preventDefault()
  clearDropMarks(ui)
  const r = row.getBoundingClientRect()
  dropAfter = e.clientY > r.top + r.height / 2
  row.classList.add(dropAfter ? 'dropAfter' : 'dropBefore')
})
ui.addEventListener('dragleave', (e) => {
  const row = e.target.closest('.songrow')
  if (row && !row.contains(e.relatedTarget)) row.classList.remove('dropBefore', 'dropAfter')
})
ui.addEventListener('drop', (e) => {
  const row = e.target.closest('.songrow')
  clearDropMarks(ui)
  if (!row || dragIndex < 0 || page.type !== 'queue' || !queue[dragIndex]) return
  e.preventDefault()
  reorderQueue(dragIndex, +row.dataset.i, dropAfter)
  dragIndex = -1
})
$('queueDrawer').addEventListener('dragstart', (e) => {
  const row = e.target.closest('.qItem')
  if (!row) return
  dragIndex = +row.dataset.qi
  e.dataTransfer.setData('text/plain', String(dragIndex))
  e.dataTransfer.effectAllowed = 'move'
})
$('queueDrawer').addEventListener('dragend', () => {
  dragIndex = -1
  clearDropMarks($('queueDrawer'))
})
$('queueDrawer').addEventListener('dragover', (e) => {
  const row = e.target.closest('.qItem')
  if (dragIndex < 0 || !row) return
  e.preventDefault()
  clearDropMarks($('queueDrawer'))
  const r = row.getBoundingClientRect()
  dropAfter = e.clientY > r.top + r.height / 2
  row.classList.add(dropAfter ? 'dropAfter' : 'dropBefore')
})
$('queueDrawer').addEventListener('drop', (e) => {
  const row = e.target.closest('.qItem')
  clearDropMarks($('queueDrawer'))
  if (!row || dragIndex < 0 || !queue[dragIndex]) return
  e.preventDefault()
  reorderQueue(dragIndex, +row.dataset.qi, dropAfter)
  dragIndex = -1
})
function playFromRow(t, rowIndex) {
  if (
    playListContext &&
    page.type !== 'queue' &&
    selection.length > 1 &&
    selection[rowIndex] &&
    same(selection[rowIndex], t)
  ) {
    queue = distinct(selection)
    shuffleHistory = []
    localSave('queue', { songs: queue })
    const pos = queue.findIndex((v) => same(v, t))
    return run(pos >= 0 ? pos : 0, { previous: true })
  }
  enqueue(t, 'play')
}
ui.addEventListener('input', (e) => {
  if (e.target.id === 'filter') refreshFilter()
})
ui.addEventListener('change', (e) => {
  const { id, value, checked } = e.target
  if (['free', 'sort'].includes(id)) refreshFilter()
  if (id === 'autoUpdate') updater.setAutomatic(checked)
  if (id === 'updateProxy') updater.setRoute(value)
  if (id === 'theme') {
    theme = value
    save('theme', theme)
    applyTheme()
  }
  if (id === 'proxy') {
    const select = e.target
    select.disabled = true
    localSave('proxy', value)
      .then(() => {
        proxyMode = value
        toast(value === 'system' ? '平台接口和音频流已切换到系统代理' : '平台接口和音频流已切换到直连')
      })
      .catch(() => {})
      .finally(() => {
        const current = $('proxy')
        if (current) {
          current.value = proxyMode
          current.disabled = false
        }
      })
  }
  if (id === 'tray') {
    tray = checked
    localSave('tray', tray).catch(() => {
      tray = !checked
      e.target.checked = tray
    })
  }
  if (id === 'playListContext') {
    playListContext = checked
    save('playListContext', playListContext)
  }

  if (id === 'chartSelect')
    go({
      type: 'home',
      s: page.s,
      chart: value,
      chartTitle: value ? e.target.selectedOptions[0].textContent : '',
    })
})

async function click(el) {
  const act = el.dataset.act,
    s = el.dataset.s || page.s || 'ne',
    i = Number(el.closest('[data-i]')?.dataset.i),
    t = selection[i]
  if (act === 'stopRemoving' && busy && removal) {
    removal.stop = true
    el.disabled = true
    el.textContent = '正在完成当前曲目…'
    return
  }
  if (busy) return
  if (act.startsWith('update')) return updater.click(act)
  switch (act) {
    case 'manage':
      picking = new TrackSelection()
      render()
      return
    case 'donePicking':
      picking = null
      render()
      return
    case 'invert':
      picking.invert(selection)
      return syncPicks()
    case 'playPicked':
      return replaceQueue(selectedRows())
    case 'queuePicked':
      return queuePicked()
    case 'morePicked':
      return morePicked()
    case 'favoritePicked':
      return favoritePicked()
    case 'movePicked':
      return localChooser(selectedRows(), true)
    case 'moveChoose':
      return confirmMove(i)
    case 'confirmMove':
      return movePicked(localLists[i])
    case 'createMove':
      return listName(false, true)
    case 'removePicked':
      return askRemovePicked()
    case 'confirmRemovePicked':
      return removePicked()
    case 'resync':
      hide()
      picking = null
      return openList()
    case 'media':
      return go({ type: 'media' })
    case 'chooseFolder':
    case 'rescan':
      return openMedia(act)
    case 'removeFolder': {
      const f = page.snap.folders[i]
      return modal(
        '从曲库移除文件夹',
        `<p>将移除「${esc(f.name)}」下的曲目，磁盘文件会保留。</p><div class="actions">${btn('close', '取消', '') + btn('forgetFolder', '移除', '', 'danger', 'data-id="' + f.id + '"')}</div>`,
      )
    }
    case 'forgetFolder':
      hide()
      return openMedia('forget_folder', el.dataset.id)
    case 'overlay':
      return overlay(overlayStatus.locked ? 'unlock' : overlayStatus.show ? 'hide' : 'show')
    case 'effects':
      return sound.effects()
    case 'sleep':
      return sound.sleep()
    case 'setTimer':
    case 'stopTimer':
    case 'extendTimer':
      return sound.setTimer(el.dataset)
    case 'presetReset':
    case 'presetSave':
    case 'presetDelete':
    case 'presetRename':
    case 'presetCancel':
      return sound.edit(act)
    case 'chartPill':
      return go({
        type: 'home',
        s: page.s,
        chart: el.dataset.id || '',
        chartTitle: el.dataset.id ? el.dataset.name : '',
      })
    case 'queueDrawer':
      return toggleQueueDrawer()
    case 'closeDrawer':
      return closeDrawer()
    case 'drawerPlay': {
      const qi = Number(el.dataset.qi)
      if (queue[qi]) return run(qi)
      break
    }
    case 'drawerRemove': {
      const qi = Number(el.dataset.qi)
      if (queue[qi]) return removeQueue(qi)
      break
    }
    case 'drawerLocate':
      $('queueDrawer').querySelector('.current')?.scrollIntoView({ block: 'center' })
      break
    case 'now':
      if (page.type !== 'now') return go({ type: 'now' })
      return go(backStack.pop() || { type: 'home', s: 'ne' }, true)
    case 'back':
      if (backStack.length) go(backStack.pop(), true)
      break
    case 'close':
      hide()
      break
    case 'home':
      go({ type: act, s: 'ne' })
      break
    case 'status':
    case 'queue':
    case 'recent':
    case 'favorites':
      go({ type: act })
      break
    case 'library':
      hide()
      go({ type: act, s: el.dataset.s || 'all' })
      break
    case 'sync': {
      const sources = keys.filter((k) => accounts[k] && (!page.s || page.s === 'all' || page.s === k))
      if (!sources.length) return accountPanel(s === 'all' ? 'ne' : s)
      await Promise.all(sources.map((k) => refreshDir(k)))
      toast(
        sources.some((k) => directoryErrors[k])
          ? '部分账号刷新失败，请查看设置与日志'
          : '已刷新云端歌单目录',
      )
      break
    }
    case 'account':
      accountPanel(s)
      break
    case 'login':
    case 'retry':
      qr(s, el.dataset.wx === 'true')
      break
    case 'channel':
      qr('qq', el.dataset.wx === 'true')
      break
    case 'logout':
      await logout(s)
      break
    case 'list': {
      const item = catalog[i]
      go({ type: 'list', s: item.s, item })
      break
    }
    case 'kind':
      page.kind = el.dataset.kind
      return search()
    case 'hit':
      return visit({ s: t.source, kind: page.kind, id: t.id, name: t.name })
    case 'collectionMore':
      return collection(true)
    case 'openLink':
      modal(
        '打开音乐链接',
        '<form id="shareForm"><textarea id="shareText" maxlength="8192" rows="4" placeholder="粘贴官方链接或分享文案，按 Ctrl + Enter 打开" aria-label="分享链接或文案" required></textarea><div class="actions"><button class="btn solid">打开</button></div></form>',
      )
      $('shareForm').onsubmit = (e) => {
        e.preventDefault()
        const text = $('shareText').value
        hide()
        openShare(text)
      }
      $('shareText').onkeydown = (e) => {
        if (e.ctrlKey && e.key === 'Enter' && !e.isComposing) {
          e.preventDefault()
          $('shareForm').requestSubmit()
        }
      }
      $('shareText').focus()
      break
    case 'tab':
      if (page.type === 'home') go({ type: 'home', s })
      else {
        page.s = s
        pagesize = 60
        render()
      }
      break
    case 'refresh':
      picking = null
      if (page.type === 'media') return openMedia('rescan')
      if (page.type === 'home') return home(true)
      if (page.type === 'search') return search()
      if (page.type === 'collection') return collection()
      if (page.type === 'list') return openList()
      if (page.type === 'publicList') return openPublic()
      if (['library', 'status'].includes(page.type))
        return click({ dataset: { act: 'sync' }, closest: () => null })
      render()
      toast('本地列表已更新')
      break
    case 'more':
      pagesize += 80
      render()
      break
    case 'all':
      if (selection.length) replaceQueue(selection)
      break
    case 'start':
      if (window.getSelection()?.toString()) return
      if (t) playFromRow(t, i)
      break
    case 'play':
      return transport.paused ? resume() : pause()
    case 'prev':
    case 'next':
      return step(act === 'prev' ? -1 : 1)
    case 'mode':
      transport.cancelPreload()
      mode = (mode + 1) % modes.length
      save('mode', mode)
      player()
      return toast(modes[mode])
    case 'mute':
      if (!output.volume) return volume(0.6)
      output.muted = !output.muted
      nativeVolume()
      player()
      break
    case 'favorite':
      return favorite(t)
    case 'favCurrent':
      return favorite(playing)
    case 'addQueue':
      return enqueue(t, 'next')
    case 'removeQueue':
      return removeQueue(i)
    case 'clearQueue':
      stop()
      queue = []
      shuffleHistory = []
      saveQueue()
      dismissFailure()
      if (page.type === 'queue') render()
      else paintRows()
      break
    case 'findForList':
    case 'localFind': {
      const local = act === 'localFind',
        list = local ? localLists.find((l) => l.id === page.id) : page.item
      go({
        type: 'search',
        adding: local ? { id: list.id, name: list.name, local } : list,
        s: local ? 'all' : 'ne',
        q: '',
      })
      $('q').focus()
      break
    }
    case 'cancelAdd':
      for (const p of backStack) if (p.adding) delete p.adding
      delete page.adding
      render()
      break
    case 'add':
      return showAdd(t, page.adding)
    case 'candidate': {
      const v = candidates[i],
        { preferred, alternate } = match
      if (!v) return
      stopPreview()
      if (alternate) {
        hide()
        return enqueue(v, 'play')
      }
      return showAdd(v, preferred)
    }
    case 'preview':
      return audition(candidates[i], el)
    case 'chooseList':
      return prepare(editLists[i], choice, true)
    case 'remove':
      return prepare(page.item, t, false)
    case 'confirm':
      return applyEdit()
    case 'nextSearch':
      return search(true)
    case 'line':
      clearTimeout(followTimer)
      readingLyrics = false
      seek(lines[i].time)
      centerLyric($('lyrics'))
      break
    case 'locate':
      hide()
      if (index < 0) return toast('尚未播放歌曲')
      if (page.type !== 'queue') go({ type: 'queue' })
      if (index >= pagesize) {
        pagesize = index + 30
        render()
      }
      ui.querySelector('.current')?.scrollIntoView({ block: 'center' })
      break
    case 'alternate':
      if (failedTrack) return matchVersions(failedTrack, null, true)
      break
    case 'dismiss':
      dismissFailure()
      break
    case 'batch':
      return batchChooser()
    case 'batchList':
      return prepareBatch(editLists[i])
    case 'batchNext':
      return prepareBatch(batch.item, batch.offset + batch.pairs.length)
    case 'batchPreview':
      return audition(batch.pairs[i][+el.closest('.batchRow').querySelector('select').value], el)
    case 'batchConfirm':
      return confirmBatch()
    case 'playingArtist':
    case 'playingAlbum':
      return openCollection(playing, act === 'playingAlbum' ? 'album' : 'artist')
    case 'artist':
      if (!window.getSelection()?.toString()) openCollection(t, 'artist')
      break
    case 'menu': {
      const r = el.getBoundingClientRect()
      return trackMenu(t, { x: r.right, y: r.bottom + 4, rightAlign: true })
    }
    case 'insert':
    case 'append':
      hide()
      return enqueue(menuTrack, act === 'insert' ? 'next' : 'last')
    case 'replace':
      hide()
      return replaceQueue([menuTrack], false)
    case 'localOne':
      return localChooser([menuTrack])
    case 'cloudOne':
      return showAdd(menuTrack, page.adding?.local ? null : page.adding)
    case 'findOther':
      return matchVersions(menuTrack, null, true)
    case 'album':
    case 'singer':
      hide()
      return openCollection(menuTrack, act === 'album' ? 'album' : 'artist')
    case 'copy':
      try {
        await navigator.clipboard.writeText(menuTrack.title + ' - ' + menuTrack.artist)
        hide()
        toast('已复制歌名和歌手')
      } catch {
        toast('无法写入剪贴板，请检查权限或手动选中歌名和歌手复制')
      }
      break
    case 'local':
      return go({ type: 'local', id: localLists[i].id })
    case 'toLocal':
      return localChooser(selectedRows())
    case 'localChoose':
      return addLocal(localLists[i].id, importRows)
    case 'removeLocal': {
      const l = localLists.find((l) => l.id === page.id)
      l.songs = l.songs.filter((v) => !same(v, t))
      localSave('playlists', localLists)
      render()
      break
    }
    case 'create':
      importRows = []
      return listName()
    case 'createFrom':
      return listName()
    case 'rename':
      return listName(true)
    case 'deleteList':
      return modal(
        '删除本地歌单',
        `<p>确定要从本机删除《${esc(localLists.find((l) => l.id === page.id).name)}》吗？</p><div class="actions">${btn('close', '取消', '')}${btn('deleteConfirmed', '删除', 'trash', 'danger')}</div>`,
      )
    case 'deleteConfirmed':
      localLists = localLists.filter((l) => l.id !== page.id)
      await localSave('playlists', localLists)
      backStack = backStack.filter((p) => p.id !== page.id && p.adding?.id !== page.id)
      hide()
      go({ type: 'library', s: 'all' }, true)
      break
    case 'export':
      exportRows = selectedRows().slice()
      exportTitle = ui.querySelector('h1').textContent
      return modal(
        '导出曲目清单',
        `<p>导出 ${exportRows.length} 首曲目的平台编号和信息。M3U 使用音桥曲目标识，不含音频或播放链接。${exportRows.some((t) => t.source === 'local') ? '本地歌曲仅导出编号，仅在本机曲库有效。' : ''}</p><div class="actions">${btn('json', 'JSON', '', 'solid')}${btn('m3u', 'M3U', '')}</div>`,
      )
    case 'json':
    case 'm3u':
      return exportList(act)
    case 'import':
      return $('importFile').click()
    case 'clearHistory':
      recent = []
      localSave('history', recent)
      render()
      break
    case 'clearLog':
      history = []
      render()
      break
    case 'forget':
      searchHistory = []
      save('searchHistory', [])
      clearSuggest()
      break
    case 'hint': {
      const hint = hints[i]
      if (hint.share) return openShare(hint.share)
      if (!page.adding && collectionId(hint.s, hint.id) && ['artist', 'album'].includes(hint.kind))
        return go({ type: 'collection', s: hint.s, kind: hint.kind, id: hint.id, name: hint.text })
      return submitSearch(hint.text)
    }
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]')
  if (btn && !btn.disabled) click(btn).catch((err) => toast(String(err)))
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('queueDrawer').hidden) {
    closeDrawer()
    return
  }
  if (panel.open || e.isComposing) return
  if (e.code === 'Space' && e.target.closest('.windowButtons button')) return
  if (picking && $('queueDrawer').hidden) {
    if (e.key === 'Escape' && !$('suggestions').hidden) return clearSuggest()
    if (e.key === 'Escape') {
      e.preventDefault()
      picking = null
      return render()
    }
    if (
      e.ctrlKey &&
      e.key.toLowerCase() === 'a' &&
      !e.target.closest('input:not([type=checkbox]),select,textarea,[contenteditable]')
    ) {
      e.preventDefault()
      picking.all(selection, true)
      return syncPicks()
    }
    if (e.code === 'Space' && e.target.closest('#pickBar button')) return
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    $('q').focus()
    $('q').select()
    return
  }
  if (e.altKey && e.key === 'ArrowLeft') {
    e.preventDefault()
    $('back').click()
    return
  }
  if (e.altKey || e.metaKey || e.ctrlKey) return
  const rangeSpace = e.code === 'Space' && e.target.matches('input[type=range]')
  if (!rangeSpace && e.target.closest('input,select,textarea,[contenteditable]')) return
  const actions = {
    Space: () => {
      if (!e.repeat) $('play').click()
    },
    ArrowLeft: () => seek(elapsed() - 5),
    ArrowRight: () => seek(elapsed() + 5),
    ArrowUp: () => volume(output.volume + 0.05),
    ArrowDown: () => volume(output.volume - 0.05),
  }
  if (Object.hasOwn(actions, e.code)) {
    e.preventDefault()
    actions[e.code]()
  }
})
setInterval(() => {
  if (
    page.type === 'list' &&
    !picking &&
    !page.loading &&
    !panel.open &&
    document.visibilityState === 'visible'
  )
    openList()
}, 300000)
function setupWindowButtons() {
  const win = window.__TAURI__?.window?.getCurrentWindow?.()
  const maximize = $('maximize')
  $('minimize').innerHTML = icon('minimize', 15)
  $('closeWindow').innerHTML = icon('close', 18)
  maximize.innerHTML = icon('maximize', 15)
  if (!win) return

  let request = 0
  async function syncMaximize() {
    const seq = ++request
    const full = await win.isMaximized()
    if (seq !== request) return
    maximize.title = full ? '还原' : '最大化'
    maximize.setAttribute('aria-label', maximize.title)
    maximize.innerHTML = icon(full ? 'restore' : 'maximize', 15)
  }
  const failed = () => toast('窗口操作失败，请重试')
  $('minimize').onclick = () => win.minimize().catch(failed)
  maximize.onclick = () => win.toggleMaximize().then(syncMaximize).catch(failed)
  // close() keeps the native CloseRequested handler and the user's tray preference.
  $('closeWindow').onclick = () => win.close().catch(failed)
  const update = () => syncMaximize().catch(failed)
  window.addEventListener('resize', update)
  update()
}
setupWindowButtons()
$('back').innerHTML = icon('back', 20)
$('glass').innerHTML = icon('search', 19)
$('refresh').innerHTML = icon('sync', 16) + '刷新'
$('report').innerHTML = icon('settings', 19) + '设置与日志'
for (const k of ['prev', 'next', 'mode', 'queue']) $(k).innerHTML = icon(k)
$('desktopLyric').innerHTML = icon('lyric', 18)
$('favCurrent').innerHTML = icon('heart')
const savedVolume = load('volume', 0.6)
output.volume = Number.isFinite(savedVolume) ? Math.min(1, Math.max(0, savedVolume)) : 0.6
nativeVolume()
$('quality').value = load('quality', 'high')
if (!$('quality').value) $('quality').value = 'high'
mode = [0, 1, 2].includes(load('mode', 0)) ? load('mode', 0) : 0
applyTheme()
async function init() {
  try {
    await Promise.all([restoreLocal(), nativeControls(), transport.ready, sound.init()])
  } catch {
    toast('本地音乐库读取失败，请检查磁盘并重启音桥')
  }
  player()
  home()
  keys.forEach(initAccount)
  updater.init()
  window.addEventListener('pagehide', savePosition)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) savePosition()
  })
}
init()
