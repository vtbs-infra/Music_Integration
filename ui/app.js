import { icon } from './icons.js'
import {
  merge,
  duration,
  same,
  safeImage,
  keyOf,
  distinct,
  parseLyrics,
  filterTracks,
  trackData,
  encodeList,
  decodeList,
} from './core.js'
import { createTransport } from './transport.js'
const $ = (id) => document.getElementById(id)
const ui = $('content'),
  panel = $('panel'),
  audio = $('audio'),
  main = document.querySelector('main')
const call = (source, action, args = {}) =>
  window.__TAURI__.core.invoke('request', { source, action, args })
const platforms = { ne: '网易云音乐', qq: 'QQ 音乐', kg: '酷狗音乐' },
  keys = Object.keys(platforms)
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
let selection = [],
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
  chartOptions = {},
  accountEpoch = {},
  searchHistory = load('searchHistory', [])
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
  const [fav, lists, played, saved, position, closeToTray] = await Promise.all(
    ['favorites', 'playlists', 'history', 'queue', 'position', 'tray'].map(localRead),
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
  if (fav == null && favorites.length && !unavailable.has('favorites')) {
    await localSave('favorites', favorites)
    localStorage.removeItem('favorites')
  }
}
function savePosition() {
  const clock = playing ? (transport.info || transport.loading ? transport.time : savedPosition) : 0
  lastSave = clock
  localSave('position', { key: keyOf(playing), time: clock, history: shuffleHistory })
}
function saveQueue() {
  localSave('queue', { songs: queue })
  savePosition()
  counts()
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
function stopPreview() {
  if (!preview) return
  const p = preview
  preview = null
  p.el.innerHTML = icon('play')
  p.audio.onended = p.audio.onerror = null
  p.audio.pause()
  p.audio.removeAttribute('src')
  p.audio.load()
  if (p.resume && same(playing, p.track) && transport.paused) transport.resume()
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
function hide() {
  if (busy) return
  addingSeq++
  stopPreview()
  document.body.append($('toast'))
  qrGeneration++
  if (challenge) {
    call(challenge.s, 'cancel', { nonce: challenge.nonce }).catch(() => {})
    challenge = null
  }
  panel.close()
  panel.innerHTML = ''
}
function modal(title, html) {
  document.body.append($('toast'))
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
     (s) => `<button data-act="account" data-s="${s}" class="side platform">${badge(s)}${platforms[s]}
 ${directoryErrors[s] ? '<i class="alertDot" title="账号需要处理"></i>' : ''}<small class="clip" title="${esc(directoryErrors[s] || accounts[s]?.nickname || '')}">${syncing[s] ? spinner : esc(accounts[s]?.nickname || (directoryErrors[s] ? '异常' : accounts[s] ? '已登录' : '登录'))}</small></button>`,
   )
   .join('')}`
  $('back').disabled = !backStack.length
  $('queue').innerHTML = icon('queue', 21)
  $('report').classList.toggle('active', page.type === 'status')
}
function go(next, back = false) {
  clearSuggest()
  if (
    !back &&
    (next.type !== page.type ||
      next.s !== page.s ||
      next.q !== page.q ||
      next.id !== page.id ||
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
  else if (page.type === 'collection') collection()
  else render()
}
function tabs(all = false) {
  return `<nav class="tabs">${(all ? ['all', ...keys] : keys).map((s) => `<button data-act="tab" data-s="${s}" class="${page.s === s ? 'selected' : ''}">${s === 'all' ? '全部' : platforms[s]}</button>`).join('')}</nav>`
}
const heading = (title, sub = '', action = '') =>
  `<div class="heading"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${action}</div>`
const playAll = () => btn('all', '播放全部', 'play', 'solid', selection.length ? '' : 'disabled')
function thumb(t, size = 160) {
  let src = safeImage(t?.cover, size)
  return `<span class="thumb">${icon('note', 19)}${src ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(src)}" alt="">` : ''}</span>`
}
document.addEventListener(
  'error',
  (e) => {
    if (e.target.tagName === 'IMG' && e.target.parentElement?.classList.contains('thumb'))
      e.target.remove()
  },
  true,
)
function table(rows, emptyText = '还没有歌曲', hint = '', action = '') {
  selection = rows
  if (!rows.length) return empty(emptyText, hint, action)
  return `<div class="tracks ${page.type === 'home' ? 'chart' : ''}"><div class="row th"><span>#</span><span>歌曲</span><span>歌手</span><span>来源</span><span>时长</span><span>操作</span></div>${rows
    .slice(0, pagesize)
    .map((t, i) => {
      let active = activeRow(t, i),
        fav = isFavorite(t)
      const del = page.type === 'list' && page.s === 'ne' && page.item.editable
      const rm = page.type === 'queue'
      const id = `data-i="${i}"`
      return `<div draggable="${rm}" class="row songrow ${active ? 'current' : ''}" ${id}>
 <button class="rank" data-act="start" title="播放"><span>${active ? icon('equal', 16) : String(i + 1).padStart(2, '0')}</span>${icon('play', 13)}</button>
 <button class="title" data-act="start" title="${esc(t.title + ' · ' + t.album)}">${thumb(t)}<span>${esc(t.title)}</span>${t.vip ? '<em>VIP</em>' : ''}</button>
 <button class="artist muted clip" data-act="artist" title="${esc(t.artist)}">${esc(t.artist || '未知歌手')}</button>
 <span class="provider">${badge(t.source)}${platforms[t.source]}</span>
 <span class="length">${duration(t.ms / 1000)}</span><div class="ops">
 ${ib('favorite', fav ? '取消本地收藏' : '收藏到本地', 'heart', '', fav ? 'liked' : '')}
 ${ib('addQueue', '下一首播放', 'add')}
 ${ib('add', page.adding ? '添加到目标歌单' : '添加到网易云歌单', 'plus')}
 ${rm ? ib('removeQueue', '从队列移除', 'minus') : del ? ib('remove', '从这张网易云歌单移除', 'minus') : page.type === 'local' ? ib('removeLocal', '从本地歌单移除', 'minus') : ''}
 <button class="icon dots" data-act="menu" title="更多操作" aria-label="更多操作">•••</button>
 </div></div>`
    })
    .join(
      '',
    )}</div>${rows.length > pagesize ? `<div class="more">${btn('more', '显示更多 · ' + pagesize + ' / ' + rows.length, '')}</div>` : ''}`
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
    <span id="filterCount">${selection.length} 首</span></div>`
}
function sourceRows() {
  if (page.type === 'list') return page.snap?.songs || []
  if (page.type === 'local') return localLists.find((l) => l.id === page.id)?.songs || []
  if (page.type === 'recent') return recent
  return favorites
}
function listTable() {
  return (
    filters() +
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
  selection = filterTracks(sourceRows(), page)
  $('filtered').innerHTML = table(selection, '没有符合筛选条件的歌曲')
  $('filterCount').textContent = selection.length + ' 首'
  for (const button of ui.querySelectorAll(
    '[data-act=all],[data-act=toLocal],[data-act=batch],[data-act=export]',
  ))
    button.disabled = !selection.length
}
function libraryTools() {
  return `<div class="strip">${btn('toLocal', '存入本地歌单', 'library', 'alt', selection.length ? '' : 'disabled')}
    ${btn('export', '导出', '', 'alt', selection.length ? '' : 'disabled')}
    ${page.type === 'list' && page.s !== 'ne' ? btn('batch', '匹配到网易云', 'sync', 'alt', selection.length ? '' : 'disabled') : ''}</div>`
}
function localShelf() {
  return `<div class="sectionTitle"><h2>本地歌单</h2><div class="tools">${btn('import', '导入', '')}${btn('create', '新建歌单', 'plus')}</div></div>
  <div class="grid localGrid">${localLists.map((l, i) => `<button class="card" data-act="local" data-i="${i}">${icon('library')}<div><b class="clip">${esc(l.name)}</b><small>${l.songs.length} 首 · 本机</small></div>${icon('chevron')}</button>`).join('') || '<p class="muted">可将不同平台的歌曲放在一起</p>'}</div>`
}
function settings() {
  return (
    heading('设置与日志', '运行日志仅保留在本次会话中。', btn('sync', '刷新账号', 'sync')) +
    `<div class="settings">
    <label>外观<select id="theme">${[
      ['auto', '跟随系统'],
      ['light', '浅色'],
      ['dark', '深色'],
    ]
      .map(([v, t]) => `<option value="${v}" ${v === theme ? 'selected' : ''}>${t}</option>`)
      .join('')}</select></label>
    <label><input type="checkbox" id="tray" ${tray ? 'checked' : ''}> 关闭窗口时最小化到托盘</label>
    <label><input type="checkbox" id="buffer" ${audio.preload === 'auto' ? 'checked' : ''}> 允许预缓冲当前歌曲</label>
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
    ui.innerHTML = `<section class="hero"><small><span></span> SOUNDWEAVE &nbsp; / &nbsp; CHARTS</small>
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
        btn('sync', '刷新目录', 'sync'),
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
  } else if (page.type === 'list') {
    const snap = page.snap
    selection = filterTracks(snap?.songs || [], page)
    const changes = snap && (snap.plus || snap.minus) ? ` · 新增 ${snap.plus} / 移除 ${snap.minus}` : ''
    const summary = page.loading
      ? '正在拉取云端歌单…'
      : snap
        ? `${snap.songs.length} 首 · ${page.cached ? '本地快照' : '已同步'} ${date(snap.time)}${changes}`
        : '尚未同步'
    ui.innerHTML =
      heading(page.item.name, summary, playAll()) +
      `<div class="strip">${badge(page.s)}${platforms[page.s]}<span>${page.item.editable ? '可回写' : '只读'}</span><div class="fill"></div>
      ${page.item.editable ? btn('findForList', '添加歌曲', 'plus', 'alt', snap && !page.loading ? '' : 'disabled') : ''}
      ${btn('refresh', '同步歌单', 'sync', 'alt', page.loading ? 'disabled' : '')}</div>` +
      (page.error
        ? snap
          ? notice(page.error, btn('refresh', '重试', 'sync'))
          : empty('暂时无法加载歌单', page.error, btn('refresh', '重新加载', 'sync'))
        : '') +
      (snap?.missing ? notice('有 ' + snap.missing + ' 首下架或不可见曲目未返回') : '') +
      (snap
        ? libraryTools() + listTable()
        : page.loading
          ? '<div class="loading">' + spinner + '正在同步</div>'
          : '')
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
    selection = filterTracks(sourceRows(), page)
    ui.innerHTML =
      heading(title, sourceRows().length + ' 首 · 仅保存在本机', playAll()) +
      (isLocal
        ? `<div class="strip">${btn('localFind', '添加歌曲', 'plus')}${btn('rename', '重命名', '')}<div class="fill"></div>${btn('deleteList', '删除歌单', 'trash')}</div>`
        : '') +
      (isRecent && recent.length ? btn('clearHistory', '清空记录', 'trash') : '') +
      (sourceRows().length
        ? libraryTools() + listTable()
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
          ? table(selection)
          : '<div class="loading">' + spinner + '正在加载</div>')
  } else if (page.type === 'status') ui.innerHTML = settings()
  else if (page.type === 'now') nowPlaying()
}
function chartPicker() {
  const rows = chartOptions[page.s] || []
  return rows.length
    ? `<select id="chartSelect" aria-label="选择榜单"><option value="">${titles[page.s]}</option>${rows
        .filter((v) => String(v.id) !== { ne: '3778678', qq: '26', kg: '8888' }[page.s])
        .map(
          (v) =>
            `<option value="${esc(v.id)}" ${String(v.id) === page.chart ? 'selected' : ''}>${esc(v.name)}</option>`,
        )
        .join('')}</select>`
    : '<h2>热门单曲</h2>'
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
function renderSearch() {
  const { adding, q, s } = page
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
          : '共 ' + selection.length + ' 首 · 保留各平台版本'
        : '在上方搜索框输入歌名或歌手',
      playAll(),
    ) +
    tabs(true) +
    errors +
    (!q
      ? ''
      : page.loading && !selection.length
        ? '<div class="loading">' + spinner + '正在查询平台</div>'
        : table(selection, '暂无搜索结果', '可以试试歌名或歌手名') +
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
        return { s, n, rows: await call(s, 'search', { q, page: n }) }
      } catch (e) {
        return { s, error: String(e), rows: [] }
      }
    }),
  )
  if (g !== generation) return
  for (const { s, n, rows, error } of data) {
    const previous = result[s]?.songs || [],
      songs = distinct([...previous, ...rows])
    result[s] = {
      songs,
      error,
      page: n || result[s]?.page || 0,
      done: !error && songs.length === previous.length,
    }
  }
  result.all = distinct([...result.all, ...merge(data.map((v) => v.rows))])
  page.loading = false
  if (more) pagesize += 100
  render()
}
async function collection() {
  const p = page,
    g = ++generation
  p.error = ''
  render()
  try {
    if (!p.id) {
      const list = await call(p.s, 'suggest', { q: p.name.slice(0, 90) })
      const correct = list.find((v) => v.kind === p.kind && v.text === p.name && v.id)
      if (g !== generation) return
      if (!correct) return go({ type: 'search', s: p.s, q: p.name })
      p.id = correct.id
    }
    p.songs = await call(p.s, p.kind, { id: String(p.id) })
  } catch (e) {
    p.error = String(e)
  }
  if (g === generation) render()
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
  if (privatePage(page)) page = { type: 'home', s }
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
async function audition(t, el) {
  const previous = preview
  stopPreview()
  if (!t || previous?.el === el) return
  const a = new Audio(),
    p = { audio: a, track: playing, el, resume: !transport.paused }
  preview = p
  if (p.resume) transport.pause()
  el.innerHTML = spinner
  const finish = () => {
    if (preview === p) stopPreview()
  }
  try {
    const data = await call(t.source, 'stream', { track: t, quality: 'standard' })
    if (preview !== p) return
    a.volume = audio.volume
    a.muted = audio.muted
    a.onended = finish
    a.onerror = () => {
      if (preview === p) {
        finish()
        toast('试听加载失败')
      }
    }
    a.src = data.url
    await a.play()
    if (preview !== p) return
    el.innerHTML = icon('pause')
    setTimeout(finish, 15000)
  } catch (e) {
    if (preview === p) {
      finish()
      toast(typeof e === 'string' ? e : '无法试听当前版本')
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
  editLists = (dirs.ne?.lists || []).filter((item) => item.editable)
  modal(
    '选择网易云目标歌单',
    '<p>每批核对 20 首，确认所选版本后才会写入。</p>' + chooseLists('batchList'),
  )
}
async function prepareBatch(item, offset = 0) {
  const seq = ++addingSeq,
    songs = selection.slice(offset, offset + 20)
  const job = (batch = { item, offset, uid: accounts.ne.uid, pairs: [] })
  modal(
    '匹配到《' + item.name + '》',
    `<div id="batchProgress">${spinner}正在匹配</div><div class="chooser" id="batchRows"></div><div class="actions" id="batchActions"></div>`,
  )
  for (const track of songs) {
    if (seq !== addingSeq) return
    let found = []
    try {
      found = await call('ne', 'search', { q: keyword(track) })
    } catch {}
    if (seq !== addingSeq) return
    const i = job.pairs.push(found) - 1,
      best = closest(found, track)
    $('batchProgress').textContent = `已匹配 ${i + 1} / ${songs.length} 首 · 勾选核对过的版本`
    $('batchRows').insertAdjacentHTML(
      'beforeend',
      `<label class="batchRow"><input type="checkbox" ${found.length ? '' : 'disabled'}><span>${esc(track.title + ' · ' + track.artist)} ${duration(track.ms / 1000)}
     <select>${found.map((v, j) => `<option value="${j}" ${j === best ? 'selected' : ''}>${esc(v.title + ' · ' + v.artist)} ${duration(v.ms / 1000)}${v.vip ? ' VIP' : ''}</option>`).join('') || '<option>未找到候选</option>'}</select></span></label>`,
    )
  }
  $('batchActions').innerHTML =
    (offset + songs.length < selection.length ? btn('batchNext', '跳到下一批', '') : '') +
    btn('batchConfirm', '确认写入勾选曲目', 'check', 'solid')
}
async function confirmBatch() {
  const { item, pairs, uid, offset } = batch
  const rows = distinct(
    [...panel.querySelectorAll('.batchRow')].flatMap((el, i) =>
      el.querySelector('input').checked ? [pairs[i][+el.querySelector('select').value]] : [],
    ),
  )
  if (!rows.length) return toast('请先勾选核对过的版本')
  busy = true
  let count = 0,
    message = ''
  modal('写入《' + item.name + '》', '<p id="batchProgress">正在核对歌单</p>')
  try {
    let snap = await call('ne', 'pull', { id: item.id })
    for (const t of rows) {
      if (snap.songs.some((x) => same(x, t))) continue
      $('batchProgress').textContent = '正在写入 ' + t.title
      const result = await call('ne', 'apply', {
        id: item.id,
        edit: { revision: snap.revision, uid, song: t.id, add: true },
      })
      snap = result.snapshot
      if (result.changed) count++
      item.count = snap.songs.length
    }
    message = '其余所选曲目已在歌单内。'
  } catch (e) {
    message = '已暂停后续写入。' + String(e)
  } finally {
    busy = false
  }
  log('ne', '批量添加', '已确认写入 ' + count + ' 首。' + message)
  modal(
    '批量添加结果',
    `<p>已确认写入 ${count} 首。${esc(message)}</p><div class="actions">${offset + pairs.length < selection.length ? btn('batchNext', '下一批', '') : ''}${btn('close', '完成', 'check', 'solid')}</div>`,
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
    item.count = snapshot.songs.length
    const entry = dirs.ne?.lists?.find((l) => l.id === item.id)
    if (entry) entry.count = item.count
    const msg = changed
      ? '已回读确认' + (add ? '添加' : '移除') + ' 1 首'
      : '云端已是预期状态，未重复提交'
    log('ne', '云端回写', item.name + ' · ' + msg)
    toast(msg)
    backStack = backStack.filter((p) => !p.adding)
    $('q').value = ''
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
const transport = createTransport(audio, {
  stream(t) {
    if (t.vip && !accounts[t.source]) throw '请登录' + platforms[t.source] + '并确认会员权益'
    return call(t.source, 'stream', { track: t, quality: $('quality').value })
  },
  update: player,
  progress: tick,
  started(t, m) {
    if (startedKey !== keyOf(t)) {
      startedKey = keyOf(t)
      recent = distinct([t, ...recent]).slice(0, 300)
      localSave('history', recent)
      log(t.source, '开始播放', t.title + ' · ' + (quality[m.actual] || m.actual || m.format))
    }
    if (same(failedTrack, t)) dismissFailure()
  },
  failed(reason, skip) {
    const track = playing
    if (!track) return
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
    if (advance) run(next, { skip: true })
  },
  ended() {
    failures.clear()
    log(playing.source, '播放结束', playing.title)
    step(1, true)
  },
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
  $('play').disabled = loading
  $('play').innerHTML = loading ? spinner : icon(paused ? 'play' : 'pause', 18)
  $('play').title = loading ? '正在加载' : paused ? '播放' : '暂停'
  $('favCurrent').classList.toggle('liked', !!t && isFavorite(t))
  $('mode').innerHTML = icon(['mode', 'repeat', 'shuffle'][mode])
  $('mode').title = modes[mode]
  const attributes = transport.broken
    ? '点击播放重试'
    : meta
      ? [
          quality[meta.actual] || meta.actual,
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
    if ('mediaSession' in navigator && 'MediaMetadata' in window) {
      const src = safeImage(t?.cover, 500)
      navigator.mediaSession.metadata = t
        ? new MediaMetadata({
            title: t.title,
            artist: t.artist,
            album: t.album,
            artwork: src ? [{ src }] : [],
          })
        : null
    }
  }
  if (t) $('song').querySelector('.spec').textContent = attributes
  if ('mediaSession' in navigator)
    navigator.mediaSession.playbackState = !t ? 'none' : paused ? 'paused' : 'playing'
  $('volumeIcon').innerHTML = icon(audio.muted || !audio.volume ? 'mute' : 'volume')
  $('volume').value = audio.muted ? 0 : Math.round(audio.volume * 100)
  paint($('volume'))
  tick()
}
const elapsed = () => (transport.info || transport.loading ? transport.time : savedPosition)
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
  if (
    !transport.paused &&
    !transport.loading &&
    !audio.seeking &&
    audio.played.length &&
    audio.played.end(0) - audio.played.start(0) > 2
  )
    failures.clear()
  if (playing && transport.info && Math.abs(time - lastSave) >= 4) savePosition()
  if (page.type === 'now') highlight(time)
  if (
    'mediaSession' in navigator &&
    navigator.mediaSession.setPositionState &&
    total > 0 &&
    time >= 0 &&
    time <= total
  ) {
    try {
      navigator.mediaSession.setPositionState({ duration: total, position: time, playbackRate: 1 })
    } catch {}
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
function run(i, { skip = false, previous = false, at = 0, paused = false } = {}) {
  if (!queue[i]) return
  if (!skip) {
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
  if (preview) {
    preview.resume = false
    stopPreview()
  }
  dragging = false
  index = i
  playing = queue[i]
  savedPosition = at
  transport.open(playing, at, !paused)
  savePosition()
  paintRows()
  if (page.type === 'now' && lyricKey !== keyOf(playing)) nowPlaying()
}
function step(inc, ended = false) {
  if (!queue.length) return toast('播放队列为空')
  let n = index < 0 ? 0 : (index + inc + queue.length) % queue.length
  if (mode === 1 && ended) n = index
  if (mode === 2 && queue.length > 1) {
    if (inc < 0) {
      while (shuffleHistory.length) {
        const key = shuffleHistory.pop(),
          prev = queue.findIndex((t) => keyOf(t) === key)
        if (prev >= 0 && prev !== index) return run(prev, { previous: true })
      }
    } else n = (index + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length
  }
  run(n)
}
function replaceQueue(rows) {
  const changed = page.type === 'queue'
  queue = distinct(rows)
  shuffleHistory = []
  localSave('queue', { songs: queue })
  if (changed) render()
  run(0, { previous: true })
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
  render()
}
function resume() {
  if (transport.loading) return
  if (!playing) {
    if (queue.length) return run(0)
    if (selection.length) return replaceQueue(selection)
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
function volume(v) {
  audio.volume = Math.max(0, Math.min(1, v))
  audio.muted = false
  save('volume', audio.volume)
  player()
}
$('volume').oninput = () => volume($('volume').value / 100)
$('quality').onchange = () => {
  save('quality', $('quality').value)
  if (playing) run(index, { at: elapsed(), paused: transport.paused })
}
if ('mediaSession' in navigator) {
  const actions = {
    play: resume,
    pause,
    previoustrack: () => step(-1),
    nexttrack: () => step(1),
    seekto: (e) => seek(e.seekTime),
    seekforward: (e) => seek(elapsed() + (e.seekOffset || 5)),
    seekbackward: (e) => seek(elapsed() - (e.seekOffset || 5)),
  }
  for (const [action, handler] of Object.entries(actions)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler)
    } catch {}
  }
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
function highlight(time) {
  if (!$('lyrics') || !lines.length) return
  const i = lines.findLastIndex((l) => l.time <= time)
  if (i === activeLine) return
  $('lyrics').querySelector('.sung')?.classList.remove('sung')
  activeLine = i
  const el = $('lyrics').children[i]
  if (el) {
    el.classList.add('sung')
    $('lyrics').scrollTo({
      top: el.offsetTop - $('lyrics').clientHeight / 2 + el.offsetHeight / 2,
      behavior: 'smooth',
    })
  }
}
async function nowPlaying() {
  const t = playing
  lyricKey = keyOf(t)
  lines = []
  activeLine = -1
  if (!t) {
    ui.innerHTML = empty('尚未播放', '点播歌曲后可在这里查看歌词')
    return
  }
  ui.innerHTML =
    heading('正在播放', platforms[t.source], btn('locate', '查看队列', 'queue')) +
    `<div class="detail"><div>${thumb(t, 500)}<h2>${esc(t.title)}</h2><p><button data-act="playingArtist">${esc(t.artist)}</button></p>
    <p><button data-act="playingAlbum">${esc(t.album || '未知专辑')}</button> · ${duration(t.ms / 1000)}</p></div>
    <div id="lyrics">${spinner}正在加载歌词</div></div>`
  const dest = $('lyrics')
  try {
    const raw = await call(t.source, 'lyrics', { id: t.id })
    if (!dest.isConnected || !same(playing, t)) return
    lines = parseLyrics(raw)
    dest.innerHTML =
      lines.map((l, i) => `<button data-act="line" data-i="${i}">${esc(l.text)}</button>`).join('') ||
      esc(raw || '暂无歌词')
    highlight(elapsed())
  } catch (e) {
    if (dest.isConnected) dest.textContent = '歌词暂不可用 · ' + String(e)
  }
}

let suggestGeneration = 0,
  suggestTimer,
  hints = [],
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
  $('suggestions').hidden = true
}
function showSuggestions(list) {
  hints = list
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
  if (e.key === 'Escape') clearSuggest()
}
$('find').onsubmit = (e) => {
  e.preventDefault()
  submitSearch($('q').value)
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#find,#suggestions')) clearSuggest()
})
function trackMenu(t) {
  menuTrack = t
  modal(
    t.title,
    `<p>${esc(t.artist + ' · ' + t.album)}</p>
    <div class="menu">${btn('insert', '下一首插播', 'add')}${btn('append', '添加到队尾', 'queue')}
    ${btn('replace', '替换队列并播放', 'play')}${btn('locate', '定位当前播放', 'equal')}
    ${btn('localOne', '添加到本地歌单', 'library')}${btn('cloudOne', '添加到网易云歌单', 'plus')}
    ${btn('findOther', '查找其他版本', 'search')}${btn('copy', '复制歌名和歌手', 'note')}
    ${btn('singer', '查看歌手', 'user')}${btn('album', '查看专辑', 'disc')}</div>`,
  )
}
function openCollection(t, kind) {
  const album = kind === 'album',
    name = album ? t.album : t.artist?.split(' / ')[0]
  if (!name) return toast('暂无相关信息')
  go({ type: 'collection', name, s: t.source, kind, id: album ? t.collection : t.singer })
}
function localChooser(rows) {
  importRows = rows.slice()
  modal(
    '存入本地歌单',
    `<p>已选择 ${rows.length} 首，自动跳过重复曲目。</p>
    <div class="chooser">${localLists.map((l, i) => `<button data-act="localChoose" data-i="${i}">${icon('library')}<span class="clip">${esc(l.name)}</span><small>${l.songs.length} 首</small></button>`).join('')}</div>
    <div class="actions">${btn('createFrom', '新建歌单', 'plus', 'solid')}</div>`,
  )
}
function addLocal(id, tracks) {
  const list = localLists.find((l) => l.id === id)
  if (!list) return toast('目标歌单已不存在')
  const before = list.songs.length
  list.songs = distinct([...list.songs, ...tracks])
  localSave('playlists', localLists)
  hide()
  if (page.type === 'local' || page.type === 'library') render()
  toast('已向《' + list.name + '》添加 ' + (list.songs.length - before) + ' 首')
}
function listName(rename = false) {
  const name = rename ? localLists.find((l) => l.id === page.id)?.name : ''
  modal(
    rename ? '重命名本地歌单' : '新建本地歌单',
    `<form id="nameForm" data-rename="${rename}"><input required maxlength="64" id="listName" placeholder="歌单名称" value="${esc(name)}"><div class="actions">${btn('saveName', '保存', 'check', 'solid')}</div></form>`,
  )
  $('listName').focus()
}
panel.addEventListener('submit', (e) => {
  e.preventDefault()
  if (e.target.id === 'matchForm')
    return matchVersions(match.track, match.preferred, match.alternate, $('keywords').value.trim())
  if (e.target.id !== 'nameForm') return
  const name = $('listName').value.trim()
  if (!name) return toast('请输入歌单名称')
  const rename = e.target.dataset.rename === 'true'
  const list = rename
    ? localLists.find((l) => l.id === page.id)
    : { id: crypto.randomUUID(), songs: distinct(importRows) }
  list.name = name
  if (!rename) localLists.unshift(list)
  localSave('playlists', localLists)
  hide()
  go({ type: 'local', id: list.id })
})
$('importFile').onchange = async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  try {
    if (file.size > 32 * 1024 * 1024) throw Error('文件过大，请分批导入')
    const list = decodeList(await file.text(), file.name)
    importRows = list.songs
    listName()
    $('listName').value = list.name
    $('nameForm').insertAdjacentHTML('afterbegin', `<p>将导入 ${importRows.length} 首曲目</p>`)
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
}
let dragIndex = -1
ui.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.songrow')
  if (!row || window.getSelection()?.toString()) return
  e.preventDefault()
  trackMenu(selection[+row.dataset.i])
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
})
ui.addEventListener('dragover', (e) => {
  if (dragIndex >= 0 && e.target.closest('.songrow')) e.preventDefault()
})
ui.addEventListener('drop', (e) => {
  const row = e.target.closest('.songrow')
  if (!row || dragIndex < 0 || page.type !== 'queue' || !queue[dragIndex]) return
  e.preventDefault()
  queue.splice(+row.dataset.i, 0, ...queue.splice(dragIndex, 1))
  index = queue.findIndex((t) => same(t, playing))
  dragIndex = -1
  saveQueue()
  render()
})
ui.addEventListener('input', (e) => {
  if (e.target.id === 'filter') refreshFilter()
})
ui.addEventListener('change', (e) => {
  const { id, value, checked } = e.target
  if (['free', 'sort'].includes(id)) refreshFilter()
  if (id === 'theme') {
    theme = value
    save('theme', theme)
    applyTheme()
  }
  if (id === 'tray') {
    tray = checked
    localSave('tray', tray).catch(() => {
      tray = !checked
      e.target.checked = tray
    })
  }
  if (id === 'buffer') {
    audio.preload = checked ? 'auto' : 'metadata'
    save('buffer', checked)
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
  if (busy) return
  switch (act) {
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
    case 'now':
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
    case 'tab':
      if (page.type === 'home') go({ type: 'home', s })
      else {
        page.s = s
        pagesize = 60
        render()
      }
      break
    case 'refresh':
      if (page.type === 'home') return home(true)
      if (page.type === 'search') return search()
      if (page.type === 'collection') return collection()
      if (page.type === 'list') return openList()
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
      if (t) enqueue(t, 'play')
      break
    case 'play':
      return transport.paused ? resume() : pause()
    case 'prev':
    case 'next':
      return step(act === 'prev' ? -1 : 1)
    case 'mode':
      mode = (mode + 1) % modes.length
      save('mode', mode)
      player()
      return toast(modes[mode])
    case 'mute':
      if (!audio.volume) return volume(0.6)
      audio.muted = !audio.muted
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
      render()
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
      if (alternate && preview) preview.resume = false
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
      seek(lines[i].time)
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
    case 'batchConfirm':
      return confirmBatch()
    case 'playingArtist':
    case 'playingAlbum':
      return openCollection(playing, act === 'playingAlbum' ? 'album' : 'artist')
    case 'artist':
      if (!window.getSelection()?.toString()) openCollection(t, 'artist')
      break
    case 'menu':
      return trackMenu(t)
    case 'insert':
    case 'append':
      hide()
      return enqueue(menuTrack, act === 'insert' ? 'next' : 'last')
    case 'replace':
      hide()
      return replaceQueue([menuTrack])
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
      await navigator.clipboard.writeText(menuTrack.title + ' - ' + menuTrack.artist)
      hide()
      toast('已复制歌名和歌手')
      break
    case 'local':
      return go({ type: 'local', id: localLists[i].id })
    case 'toLocal':
      return localChooser(selection)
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
      exportRows = selection.slice()
      exportTitle = ui.querySelector('h1').textContent
      return modal(
        '导出曲目清单',
        `<p>导出 ${selection.length} 首曲目的平台编号和信息。M3U 使用音桥曲目标识，不含音频或播放链接。</p><div class="actions">${btn('json', 'JSON', '', 'solid')}${btn('m3u', 'M3U', '')}</div>`,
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
      if (!page.adding && hint.id && ['artist', 'album'].includes(hint.kind))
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
  if (panel.open || e.isComposing) return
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
  if (e.altKey || e.metaKey || e.ctrlKey || e.target.closest('input,select,textarea,[contenteditable]'))
    return
  const actions = {
    Space: () => {
      if (!e.repeat) $('play').click()
    },
    ArrowLeft: () => seek(elapsed() - 5),
    ArrowRight: () => seek(elapsed() + 5),
    ArrowUp: () => volume(audio.volume + 0.05),
    ArrowDown: () => volume(audio.volume - 0.05),
  }
  if (Object.hasOwn(actions, e.code)) {
    e.preventDefault()
    actions[e.code]()
  }
})
setInterval(() => {
  if (page.type === 'list' && !page.loading && !panel.open && document.visibilityState === 'visible')
    openList()
}, 300000)
$('back').innerHTML = icon('back', 20)
$('glass').innerHTML = icon('search', 19)
$('refresh').innerHTML = icon('sync', 16) + '刷新'
$('report').innerHTML = icon('settings', 19) + '设置与日志'
for (const k of ['prev', 'next', 'mode', 'queue']) $(k).innerHTML = icon(k)
$('favCurrent').innerHTML = icon('heart')
const savedVolume = load('volume', 0.6)
audio.volume = Number.isFinite(savedVolume) ? Math.min(1, Math.max(0, savedVolume)) : 0.6
audio.preload = load('buffer', true) ? 'auto' : 'metadata'
$('quality').value = load('quality', 'high')
if (!$('quality').value) $('quality').value = 'high'
mode = [0, 1, 2].includes(load('mode', 0)) ? load('mode', 0) : 0
applyTheme()
async function init() {
  try {
    await restoreLocal()
  } catch {
    toast('本地音乐库读取失败，请检查磁盘并重启音桥')
  }
  player()
  home()
  keys.forEach(initAccount)
  window.addEventListener('pagehide', savePosition)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) savePosition()
  })
}
init()
