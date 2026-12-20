// Keep update state across navigation and re-renders of the settings page.
export function createUpdater({ btn, esc, load, save, modal, toast, install }) {
  const $ = (id) => document.getElementById(id)
  let current = '',
    phase = 'idle',
    release = null,
    percent = 0,
    error = ''
  let automatic = load('checkAtLaunch', false) === true
  const routes = { music: '跟随音乐设置', direct: '直连', system: '跟随系统代理' }
  const stored = load('updateProxy', 'music')
  let route = Object.hasOwn(routes, stored) ? stored : 'music'
  let dismissed = load('dismissedUpdate', '')
  const showBadge = () => release && release.version !== dismissed
  async function request(action) {
    const { invoke, Channel } = window.__TAURI__.core
    const progress = new Channel()
    if (action === 'download')
      progress.onmessage = (value) => {
        if (phase !== 'downloading') return
        percent = value
        if ($('updateProgress')) $('updateProgress').value = value
        if ($('updatePercent')) $('updatePercent').textContent = value + '%'
      }
    return invoke('update', { action, route, version: release?.version ?? null, progress })
  }
  function content() {
    const downloading = ['downloading', 'cancelling'].includes(phase)
    const ready = phase === 'ready'
    const status = {
      idle: '从 GitHub Releases 获取稳定版',
      checking: '正在检查新版本…',
      current: '已是最新稳定版',
      unpublished: '暂未发布可用的更新清单',
      available: '发现新版本',
      ready: '下载完成，校验已通过',
      downloading: '正在下载',
      cancelling: '正在取消…',
      installing: '正在重启…',
    }
    const version = release
      ? 'v' + esc(release.version) + ' · ' + (release.bytes / 1048576).toFixed(1) + ' MB'
      : ''
    const action = downloading
      ? btn('updateCancel', '取消下载', '', 'alt', phase === 'cancelling' ? 'disabled' : '')
      : ready
        ? btn('updateConfirm', '重启更新', 'sync', 'solid')
        : release
          ? btn(
              'updateDownload',
              '下载更新',
              'download',
              'solid',
              phase === 'installing' ? 'disabled' : '',
            )
          : btn('updateCheck', '检查更新', 'sync', 'alt', phase === 'checking' ? 'disabled' : '')
    const choices = Object.entries(routes)
      .map(([id, name]) => `<option value="${id}" ${route === id ? 'selected' : ''}>${name}</option>`)
      .join('')
    const more = [
      phase === 'available' && btn('updateCheck', '重新检查', ''),
      (phase === 'available' || ready) && showBadge() && btn('updateDismiss', '忽略此版本', ''),
    ]
      .filter(Boolean)
      .join('')
    return `<div class="updateInfo">
      <div><b>软件更新</b> <span>${current ? '当前版本 v' + esc(current) : '音桥'}</span></div>
      <p role="status">${status[phase]} ${version}</p>
      ${release?.notes ? '<p class="releaseNotes">' + esc(release.notes) + '</p>' : ''}
      ${error ? '<p class="updateError" role="alert">' + esc(error) + '</p>' : ''}
      ${downloading ? `<div class="updateMeter"><progress id="updateProgress" max="100" value="${percent}" aria-label="更新下载进度"></progress><span id="updatePercent">${percent}%</span></div>` : ''}
      ${more ? '<div class="updateExtras">' + more + '</div>' : ''}
      </div><div class="updateTools">
      <label>更新代理<select id="updateProxy" ${downloading || ['checking', 'installing'].includes(phase) ? 'disabled' : ''}>${choices}</select></label>
      <div class="updateActions"><label title="每天最多自动检查一次，不会自动下载或安装"><input type="checkbox" id="autoUpdate" ${automatic ? 'checked' : ''}> 启动时检查</label>${action}</div></div>`
  }
  function repaint() {
    if ($('updateBox')) $('updateBox').innerHTML = content()
    $('report').classList.toggle('hasUpdate', !!showBadge())
  }
  async function check(background = false) {
    if (!['idle', 'current', 'unpublished', 'available'].includes(phase)) return
    release = null
    phase = 'checking'
    error = ''
    save('updateLastCheck', Date.now())
    repaint()
    try {
      const result = await request('check')
      phase = result.status
      if (phase === 'available') {
        release = result
        if (background && showBadge() && !$('panel').open)
          toast('发现音桥 v' + result.version + '，可在「设置与日志」中更新')
      }
    } catch (e) {
      phase = 'idle'
      error = String(e)
    }
    repaint()
  }
  async function download() {
    if (phase !== 'available') return
    error = ''
    percent = 0
    phase = 'downloading'
    repaint()
    try {
      await request('download')
      phase = 'ready'
      if (!$('updateBox') && !$('panel').open) toast('更新已就绪，可在「设置与日志」中重启更新')
    } catch (e) {
      phase = 'available'
      if (String(e) !== '已取消下载') error = String(e)
    }
    repaint()
  }
  async function click(action) {
    if (action === 'updateCheck') return check()
    if (action === 'updateDismiss' && release && ['available', 'ready'].includes(phase)) {
      dismissed = release.version
      save('dismissedUpdate', dismissed)
      repaint()
      return
    }
    if (action === 'updateDownload') return download()
    if (action === 'updateCancel' && phase === 'downloading') {
      phase = 'cancelling'
      repaint()
      return request('cancel')
    }
    if (phase !== 'ready') return
    if (action === 'updateConfirm') {
      modal(
        '重启并更新至 v' + release.version,
        `<p>音桥将暂停播放、保存进度并重新启动。账号和歌单会保留，旧程序会备份在原目录。若退出音桥，本次下载将清除。</p>
        <div class="actions">${btn('close', '稍后', '')}${btn('updateInstall', '重启并更新', 'sync', 'solid')}</div>`,
      )
    }
    if (action === 'updateInstall') {
      phase = 'installing'
      error = ''
      repaint()
      try {
        await install(() => request('install'))
      } catch (e) {
        phase = 'ready'
        error = String(e)
        repaint()
      }
    }
  }
  return {
    html: () => `<section id="updateBox">${content()}</section>`,
    click,
    setRoute(value) {
      if (!Object.hasOwn(routes, value)) return
      route = value
      save('updateProxy', route)
    },
    setAutomatic(on) {
      automatic = on
      save('checkAtLaunch', on)
    },
    async init() {
      try {
        current = await request('info')
        repaint()
        const elapsed = Date.now() - Number(load('updateLastCheck', 0))
        if (automatic && (elapsed >= 86400000 || elapsed < 0)) await check(true)
      } catch {
        error = '无法获取本机版本，请重新启动音桥'
        repaint()
      }
    },
  }
}
