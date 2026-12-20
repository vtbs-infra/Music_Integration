import { icon } from './icons.js'
import { playbackProof, merge, duration, same, safeImage } from './core.js'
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
let favorites = load('favorites', []),
  queue = [],
  index = -1,
  playing = null,
  mode = 0,
  playback = 0,
  toastId,
  progress = null,
  meta = null
const milestones = load('ne-checks', {})
function resetChecks() {
  for (const k of Object.keys(milestones)) delete milestones[k]
  save('ne-checks', milestones)
}
function passed(k) {
  milestones[k] = Date.now()
  save('ne-checks', milestones)
}
function checks() {
  return (
    '<div class="progressTitle"><b>网易云音乐验证</b><small>保留最近一次通过时间，退出账号后清除</small></div><div class="milestones">' +
    Object.entries({
      login: '独立扫码',
      restore: '重启恢复',
      pull: '歌单拉取',
      push: '云端回写',
      vip: 'VIP 整曲',
    })
      .map(([key, title]) => {
        const at = milestones[key]
        return `<div class="${at ? 'passed' : ''}"><b>${icon(at ? 'check' : 'clock', 15)}${title}</b><small>${at ? new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '待验证'}</small></div>`
      })
      .join('') +
    '</div>'
  )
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
  qrGeneration++
  if (challenge) {
    call(challenge.s, 'cancel', { nonce: challenge.nonce }).catch(() => {})
    challenge = null
  }
  panel.close()
  panel.innerHTML = ''
}
function modal(title, html) {
  panel.innerHTML = `<div class="modalHead"><h2>${esc(title)}</h2>${ib('close', '关闭', 'close')}</div>${html}`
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
    ['queue', '播放队列', 'queue'],
  ]
  $('side').innerHTML = `<div class="label">音乐库</div>${nav
    .map(
      ([key, label, ico]) =>
        `<button class="side ${page.type === key || (key === 'library' && page.type === 'list') ? 'active' : ''}" data-act="${key}">${icon(ico, 19)}${label}${['favorites', 'queue'].includes(key) ? `<small>${key === 'queue' ? queue.length : favorites.length}</small>` : ''}</button>`,
    )
    .join('')}
 <div class="label providers">音乐账号</div>${keys
   .map(
     (s) => `<button data-act="account" data-s="${s}" class="side platform">${badge(s)}${platforms[s]}
 ${accounts[s] ? `<small title="${esc(accounts[s].nickname || '已保存')}">${syncing[s] ? spinner : directoryErrors[s] ? '待验证' : '已登录'}</small>` : '<small>登录</small>'}</button>`,
   )
   .join('')}`
  $('back').disabled = !backStack.length
  $('user').hidden = !accounts.ne
  $('user').innerHTML = accounts.ne ? icon('user', 16) + esc(accounts.ne.nickname || '网易云账号') : ''
  $('queue').innerHTML = icon('queue', 21)
  $('report').classList.toggle('active', page.type === 'status')
}
function go(next, back = false) {
  target = null
  if (!back && JSON.stringify(next) !== JSON.stringify(page)) backStack = [...backStack.slice(-24), page]
  page = next
  pagesize = 60
  main.scrollTop = 0
  generation++
  $('q').value = page.q || ''
  if (page.type === 'home') home()
  else if (page.type === 'search') search()
  else if (page.type === 'list') openList()
  else render()
}
function tabs(all = false) {
  return `<nav class="tabs">${(all ? ['all', ...keys] : keys).map((s) => `<button data-act="tab" data-s="${s}" class="${page.s === s ? 'selected' : ''}">${s === 'all' ? '全部' : platforms[s]}</button>`).join('')}</nav>`
}
const heading = (title, sub = '', action = '') =>
  `<div class="heading"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${action}</div>`
const playAll = () => btn('all', '播放全部', 'play', 'solid', selection.length ? '' : 'disabled')
function thumb(t) {
  let src = safeImage(t?.cover)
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
  return `<div class="tracks"><div class="row th"><span>#</span><span>歌曲</span><span>歌手</span><span>来源</span><span>时长</span><span>操作</span></div>${rows
    .slice(0, pagesize)
    .map((t, i) => {
      let active = same(playing, t),
        fav = isFavorite(t)
      const del = page.type === 'list' && page.s === 'ne' && page.item.editable
      const rm = page.type === 'queue'
      const id = `data-i="${i}"`
      return `<div class="row songrow ${active ? 'current' : ''}" ${id}>
 <button class="rank" data-act="start" title="播放"><span>${active ? icon('equal', 16) : String(i + 1).padStart(2, '0')}</span>${icon('play', 13)}</button>
 <button class="title" data-act="start" title="${esc(t.title + ' · ' + t.album)}">${thumb(t)}<span>${esc(t.title)}</span>${t.vip ? '<em>VIP</em>' : ''}</button>
 <span class="muted clip" title="${esc(t.artist)}">${esc(t.artist || '未知歌手')}</span>
 <span class="provider">${badge(t.source)}${platforms[t.source]}</span>
 <span class="length">${duration(t.ms / 1000)}</span><div class="ops">
 ${ib('favorite', fav ? '取消本地收藏' : '收藏到本地', 'heart', '', fav ? 'liked' : '')}
 ${ib('addQueue', '下一首播放', 'add')}
 ${rm ? ib('removeQueue', '从队列移除', 'minus') : del ? ib('remove', '从这张网易云歌单移除', 'minus') : ib('add', t.source === 'ne' ? '添加到网易云歌单' : '在网易云匹配版本并添加', 'plus')}
 </div></div>`
    })
    .join(
      '',
    )}</div>${rows.length > pagesize ? `<div class="more">${btn('more', '显示更多 · ' + pagesize + ' / ' + rows.length, '')}</div>` : ''}`
}
function render() {
  sidebar()
  selection = []
  if (page.type === 'home') {
    const s = page.s,
      tracks = charts[s]
    const action = accounts[s]
      ? btn('library', '我的歌单', 'library', 'glass', `data-s="${s}"`)
      : btn('login', '登录' + platforms[s], 'login', 'glass', `data-s="${s}"`)
    ui.innerHTML = `<section class="hero"><small><span></span> SOUNDWEAVE &nbsp; / &nbsp; CHARTS</small>
    <h1>${titles[s]}</h1><p>${tracks?.length ? '当前收录前 ' + tracks.length + ' 首' : '热门单曲精选'} &nbsp; · &nbsp; ${platforms[s]}原平台播放</p>
    <div>${btn('all', '播放全部', 'play', 'bright', tracks?.length ? '' : 'disabled')}${action}</div></section>
    <div class="sectionTitle"><h2>热门单曲</h2>${tabs()}</div>
    ${page.error ? notice(page.error, btn('refresh', '重试', 'sync')) : !tracks ? `<div class="loading">${spinner}正在加载榜单</div>` : table(tracks)}`
  } else if (page.type === 'search') {
    const sources = page.s === 'all' ? keys : [page.s]
    selection = merge(sources.map((s) => result[s]?.songs || []))
    const failures = sources
      .filter((s) => result[s]?.error)
      .map((s) => platforms[s] + ' · ' + result[s].error)
    const loading = sources.some((s) => !result[s])
    ui.innerHTML =
      heading(
        page.q,
        loading ? '正在搜索…' : `共 ${selection.length} 首 · 同名曲目保留各自平台版本`,
        playAll(),
      ) +
      tabs(true) +
      failures.map((x) => notice(x)).join('') +
      (loading && !selection.length
        ? `<div class="loading">${spinner}正在查询平台</div>`
        : table(selection, '暂无搜索结果', '可以试试歌名或歌手名'))
  } else if (page.type === 'library') {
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
    selection = snap?.songs || []
    const summary = page.loading
      ? '正在拉取云端歌单…'
      : snap
        ? `${selection.length} 首 · ${page.cached ? '本地快照' : '已同步'} ${date(snap.time)} · 新增 ${snap.plus} / 移除 ${snap.minus}`
        : '尚未同步'
    ui.innerHTML =
      heading(page.item.name, summary, playAll()) +
      `<div class="strip">${badge(page.s)}${platforms[page.s]}<span>${page.item.editable ? '可回写' : '只读'}</span><div class="fill"></div>
     ${page.item.editable ? btn('findForList', '添加歌曲', 'plus', 'alt', snap && !page.loading ? '' : 'disabled') : ''}${btn('refresh', '同步歌单', 'sync', 'alt', page.loading ? 'disabled' : '')}</div>` +
      (page.error ? notice(page.error) : '') +
      (page.loading && !snap
        ? ''
        : table(selection, '歌单是空的', page.item.editable ? '点击添加歌曲，选择要写回的曲目。' : ''))
  } else if (['queue', 'favorites'].includes(page.type)) {
    const fav = page.type === 'favorites'
    selection = fav ? favorites : queue
    ui.innerHTML =
      heading(
        fav ? '本地收藏' : '播放队列',
        selection.length +
          ' 首 · ' +
          (fav ? '仅保存在本机，可混合收藏三平台歌曲' : '按每首歌的原平台播放'),
        playAll(),
      ) +
      table(
        selection,
        fav ? '还没有收藏' : '队列为空',
        fav ? '点击歌曲旁的爱心，把它留在这里。' : '点播一首歌，或把歌曲加入下一首。',
        btn('home', '发现音乐', 'home'),
      )
  } else if (page.type === 'status') {
    ui.innerHTML =
      heading(
        '验证记录',
        '仅展示本次运行的结果，不记录授权凭据和音频地址。',
        btn('sync', '核验账号', 'sync'),
      ) +
      `<div class="checks">${keys.map((s) => `<button data-act="account" data-s="${s}">${badge(s)}<span>${platforms[s]}</span><b>${!accounts[s] ? '未登录' : syncing[s] ? '核验中' : directoryErrors[s] ? '待核验' : (dirs[s]?.lists?.length || 0) + ' 张歌单'}</b></button>`).join('')}</div>
    ${checks()}
    <div class="guide">扫码后重启音桥，检查会话恢复记录。在手机上改动歌单后点击「同步歌单」，再向自建歌单添加一首歌曲。选择带 VIP 标记的歌曲，从头连续播完后查看核验结果。</div>
    ${history.length ? history.map((r) => `<div class="event">${badge(r.s)}<b>${esc(r.event)}</b><span class="${r.ok ? '' : 'warn'}">${esc(r.text)}</span><time>${r.time}</time></div>`).join('') : empty('暂无验证记录', '登录或播放歌曲后，结果会显示在这里。', '', 'log')}`
  }
}
async function home(force = false) {
  const { s } = page,
    g = ++generation
  if (force) delete charts[s]
  page.error = ''
  render()
  if (charts[s]) return
  try {
    charts[s] = await call(s, 'chart')
  } catch (e) {
    if (g === generation) page.error = String(e)
  }
  if (g === generation) render()
}
async function search() {
  const g = ++generation,
    q = page.q
  result = {}
  render()
  await Promise.all(
    keys.map(async (s) => {
      try {
        const songs = await call(s, 'search', { q })
        if (g === generation) result[s] = { songs }
      } catch (e) {
        if (g === generation) result[s] = { error: String(e) }
      }
      if (g === generation) render()
    }),
  )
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
    if (restore && s === 'ne') passed('restore')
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
    syncing[s] = false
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
      p.snap = await call(s, 'cached', { id })
      p.cached = true
      if (g === generation) render()
    }
    const data = await call(s, 'pull', { id })
    if (g !== generation) return
    p.snap = data
    p.cached = false
    p.item.count = data.songs.length
    if (s === 'ne') passed('pull')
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
  try {
    const saved = await call(s, 'account')
    if (saved) {
      accounts[s] = saved.account
      dirs[s] = saved.directory
      await refreshDir(s, true)
    }
  } catch (e) {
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
 <div class="actions">${btn('logout', '退出账号', '', 'danger', `data-s="${s}"`)}${btn('library', '查看歌单', 'library', 'solid', `data-s="${s}"`)}</div>`,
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
          accounts[s] = v.account
          delete directoryErrors[s]
          if (s === 'ne') {
            resetChecks()
            passed('login')
          }
          log(s, '独立登录', '扫码授权完成，已加密保存会话')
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
async function logout(s) {
  hide()
  await call(s, 'logout')
  if (s === 'ne') resetChecks()
  if (playing?.source === s) stop()
  queue = queue.filter((t) => t.source !== s)
  index = playing ? queue.findIndex((t) => same(t, playing)) : -1
  delete accounts[s]
  delete dirs[s]
  delete directoryErrors[s]
  history = history.filter((e) => e.s !== s)
  backStack = []
  charts = {}
  go({ type: 'home', s }, true)
  toast('本机会话与歌单快照已清除')
}
let target = null,
  candidates = [],
  choice = null,
  editLists = [],
  pending = null
async function showAdd(track, preferred = null) {
  if (!accounts.ne) return qr('ne')
  if (track.source !== 'ne') {
    modal(
      '在网易云匹配版本',
      `<p>原曲 · ${esc(track.title)} / ${esc(track.artist)} · ${duration(track.ms / 1000)}</p><div id="matches" class="chooser">${spinner}</div>`,
    )
    try {
      const songs = await call('ne', 'search', { q: (track.title + ' ' + track.artist).slice(0, 90) })
      if (!$('matches')) return
      candidates = songs
      $('matches').innerHTML =
        songs
          .map(
            (t, i) =>
              `<button data-act="candidate" data-i="${i}">${thumb(t)}<span class="clip">${esc(t.title)}<small>${esc(t.artist + ' · ' + t.album)}</small></span><small>${duration(t.ms / 1000)}</small></button>`,
          )
          .join('') || '没有找到可选版本'
    } catch (e) {
      if ($('matches')) $('matches').textContent = e
    }
    return
  }
  choice = track
  if (preferred) return prepare(preferred, track, true)
  editLists = (dirs.ne?.lists || []).filter((item) => item.editable)
  modal(
    '添加到网易云歌单',
    `<p>${esc(track.title)} · ${esc(track.artist)}</p>
 <div class="chooser">${editLists.map((l, i) => `<button data-act="chooseList" data-i="${i}">${icon('library')}<span class="clip">${esc(l.name)}</span><small>${l.count} 首</small></button>`).join('') || '没有可编辑的歌单。请刷新账号目录，或先在网易云创建一张测试歌单。'}</div>`,
  )
}
async function prepare(item, track, add) {
  const prev = page.type === 'list' && page.s === 'ne' && page.item.id === item.id ? page.snap : null
  const a = accounts.ne
  if (!a) return qr('ne')
  modal('确认歌单改动', `<div class="loading" id="preview">${spinner}正在核对歌单</div>`)
  const dest = $('preview')
  try {
    const snap = prev || (await call('ne', 'pull', { id: item.id }))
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
    const entry = dirs.ne.lists.find((l) => l.id === item.id)
    if (entry) entry.count = item.count
    const msg = changed
      ? '已回读确认' + (add ? '添加' : '移除') + ' 1 首'
      : '云端已是预期状态，未重复提交'
    if (changed) passed('push')
    log('ne', '云端回写', item.name + ' · ' + msg)
    toast(msg)
    target = null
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
function player() {
  $('play').innerHTML = icon(audio.paused ? 'play' : 'pause', 18)
  $('play').title = audio.paused ? '播放' : '暂停'
  $('favCurrent').classList.toggle('liked', playing && isFavorite(playing))
  $('mode').innerHTML = icon(['mode', 'repeat', 'shuffle'][mode])
  $('mode').title = ['列表循环', '单曲循环', '随机播放'][mode]
  const t = playing
  const attributes = meta
    ? [
        quality[meta.actual] || meta.actual,
        meta.format?.toUpperCase(),
        meta.kbps ? meta.kbps + ' kbps' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '正在取流'
  $('song').innerHTML = t
    ? `${thumb(t)}<div><b class="clip">${esc(t.title)}</b><small class="clip">${esc(t.artist)} · ${platforms[t.source]}</small><span class="spec">${esc(attributes)}</span></div>`
    : `<span class="blank">${icon('disc', 27)}</span><div><b>尚未播放</b><small>选择一首歌曲开始聆听</small></div>`
  $('volumeIcon').innerHTML = icon(audio.muted || !audio.volume ? 'mute' : 'volume')
  $('volume').value = audio.muted ? 0 : Math.round(audio.volume * 100)
  paint($('volume'))
  tick()
}
function tick() {
  $('pos').textContent = duration(audio.currentTime)
  $('dur').textContent = duration(audio.duration || playing?.ms / 1000 || 0)
  $('seek').value = audio.duration ? (audio.currentTime / audio.duration) * 1000 : 0
  paint($('seek'))
}
function stop() {
  playback++
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  playing = null
  meta = null
  progress = null
  player()
}
function failPlay(reason) {
  if (!playing || progress?.failed) return
  progress = { failed: true }
  log(playing.source, '播放未完成', playing.title + ' · ' + reason, false)
  toast(reason)
  meta = { actual: '播放未完成' }
  player()
}
async function run(i, resumeAt = 0) {
  if (!queue[i]) return
  const g = ++playback
  index = i
  playing = queue[i]
  meta = null
  progress = {}
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  player()
  render()
  const t = playing
  if (t.vip && !accounts[t.source]) {
    failPlay('请先登录' + platforms[t.source] + '，或选择一首免费歌曲')
    return
  }
  try {
    const m = await call(t.source, 'stream', { track: t, quality: $('quality').value })
    if (g !== playback) return
    meta = m
    audio.src = m.url
    if (resumeAt > 0) audio.currentTime = resumeAt
    await audio.play()
    if (g !== playback) return
    player()
    const info = playbackProof(t, m, audio.duration, 0, false)
    log(
      t.source,
      t.vip ? 'VIP 曲目起播' : '开始播放',
      t.title +
        ' · ' +
        (quality[m.actual] || m.actual || m.format) +
        ' · ' +
        duration(audio.duration) +
        ' / ' +
        duration(t.ms / 1000),
    )
    if (info.text.includes('可能仅提供试听')) {
      toast(info.text)
      log(t.source, '时长异常', info.text, false)
    }
  } catch (e) {
    if (g === playback)
      failPlay(typeof e === 'string' ? e : '音频未能播放，请检查网络、账号权益或切换音质')
  }
}
function step(inc, ended = false) {
  if (!queue.length) return toast('播放队列为空')
  let n = (index + inc + queue.length) % queue.length
  if (mode === 1 && ended) n = index
  if (mode === 2 && queue.length > 1)
    n = (index + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length
  run(n)
}
audio.ontimeupdate = tick
audio.onpause = audio.onplay = player
audio.onerror = () => {
  if (audio.getAttribute('src')) failPlay('音频加载或解码失败，请重试或切换音质')
}
audio.onended = () => {
  if (!playing || !meta || progress.failed) return
  let seconds = 0
  for (let i = 0; i < audio.played.length; i++) seconds += audio.played.end(i) - audio.played.start(i)
  const proof = playbackProof(playing, meta, audio.duration, seconds, true)
  if (proof.ok && playing.vip && playing.source === 'ne') passed('vip')
  log(
    playing.source,
    playing.vip ? 'VIP 整曲核验' : '播放结束',
    playing.title + ' · ' + proof.text,
    proof.ok,
  )
  if (!proof.ok) toast(proof.text)
  if (queue.length > 1 || mode === 1) step(1, true)
  else player()
}
$('seek').oninput = () => {
  if (Number.isFinite(audio.duration)) audio.currentTime = (audio.duration * $('seek').value) / 1000
  tick()
}
$('volume').oninput = () => {
  audio.volume = $('volume').value / 100
  audio.muted = false
  save('volume', audio.volume)
  player()
}
$('quality').onchange = () => {
  save('quality', $('quality').value)
  if (playing) run(index, audio.currentTime)
}
$('find').onsubmit = (e) => {
  e.preventDefault()
  const q = $('q').value.trim()
  if (!q) return
  if (target) {
    go({ type: 'search', s: 'ne', q, adding: target })
    target = null
  } else go({ type: 'search', s: 'all', q })
}
function favorite(t) {
  if (!t) return
  if (isFavorite(t)) favorites = favorites.filter((x) => !same(x, t))
  else favorites.unshift(t)
  save('favorites', favorites)
  render()
  player()
}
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
          ? '部分账号未核验，请检查验证记录'
          : '已刷新云端歌单目录',
      )
      break
    }
    case 'user':
      accountPanel('ne')
      break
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
        page.adding = null
        pagesize = 60
        render()
      }
      break
    case 'refresh':
      if (page.type === 'home') return home(true)
      if (page.type === 'search') return search()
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
    case 'start':
      if (!selection.length) return
      queue = [...selection]
      return run(act === 'all' ? 0 : i)
    case 'play':
      if (!playing) {
        if (queue.length) return run(0)
        if (selection.length) {
          queue = [...selection]
          return run(0)
        }
        return toast('请先选择一首歌')
      }
      if (!audio.paused) return audio.pause()
      if (progress?.failed || !audio.src) return run(index)
      return audio.play()
    case 'prev':
    case 'next':
      step(act === 'prev' ? -1 : 1)
      break
    case 'mode':
      mode = (mode + 1) % 3
      player()
      toast($('mode').title)
      break
    case 'mute':
      audio.muted = !audio.muted
      player()
      break
    case 'favorite':
      favorite(t)
      break
    case 'favCurrent':
      favorite(playing)
      break
    case 'addQueue':
      queue.splice(index + 1, 0, t)
      render()
      toast('已加入播放队列')
      break
    case 'removeQueue':
      queue.splice(i, 1)
      if (i === index) {
        stop()
        index = -1
      } else if (i < index) index--
      render()
      break
    case 'findForList':
      target = page.item
      $('q').focus()
      $('q').select()
      toast('在上方搜索歌曲，点击 ＋ 添加到「' + target.name + '」')
      break
    case 'add':
      return showAdd(t, page.adding)
    case 'candidate':
      return showAdd(candidates[i])
    case 'chooseList':
      return prepare(editLists[i], choice, true)
    case 'remove':
      return prepare(page.item, t, false)
    case 'confirm':
      return applyEdit()
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]')
  if (btn && !btn.disabled) click(btn).catch((err) => toast(String(err)))
})
document.addEventListener('keydown', (e) => {
  if (panel.open) return
  if (e.ctrlKey && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    $('q').focus()
    $('q').select()
  }
  if (e.code === 'Space' && !e.target.closest('input,select,button')) {
    e.preventDefault()
    $('play').click()
  }
})
setInterval(() => {
  if (page.type === 'list' && !page.loading && !panel.open && document.visibilityState === 'visible')
    openList()
}, 300000)
$('back').innerHTML = icon('back', 20)
$('glass').innerHTML = icon('search', 19)
$('refresh').innerHTML = icon('sync', 16) + '刷新'
$('report').innerHTML = icon('log', 19) + '验证记录'
for (const k of ['prev', 'next', 'mode', 'queue']) $(k).innerHTML = icon(k)
$('favCurrent').innerHTML = icon('heart')
audio.volume = load('volume', 0.6)
$('quality').value = load('quality', 'high')
player()
home()
keys.forEach(initAccount)
