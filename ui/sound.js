import { icon } from './icons.js'
import { same } from './core.js'
const factory = {
  原声: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  流行: [-1, 1, 2, 2, 1, 0, 1, 2, 1, 0],
  摇滚: [4, 3, 1, -1, -2, 0, 2, 3, 3, 2],
  人声增强: [-3, -2, -1, 0, 2, 3, 3, 2, 0, -1],
  低音增强: [5, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  古典: [2, 2, 1, 0, -1, 0, 1, 2, 2, 1],
  电子: [4, 4, 1, 0, -1, 1, 0, 2, 4, 4],
  深夜柔和: [-3, -1, 0, 1, 2, 1, 0, -1, -3, -4],
}
const freqs = [31, 62, 125, 250, 500, '1k', '2k', '4k', '8k', '16k']
const defaults = {
  enabled: false,
  auto: true,
  preamp: 0,
  bands: factory['原声'].slice(),
  lufs: 0,
  device: '',
  fade: 0,
  manual: false,
  album: true,
  preset: '原声',
}
export function fadeFor(a, b, prefs, manual, mode) {
  if (!a || !b || same(a, b) || mode === 1 || (manual && !prefs.manual)) return 0
  if (
    prefs.album &&
    a.album &&
    a.album === b.album &&
    (a.artist === b.artist || (a.source === b.source && a.collection && a.collection === b.collection))
  )
    return 0
  return prefs.fade
}
export function soundPanel({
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
  playing,
  savePosition,
  changed,
}) {
  let prefs = structuredClone(defaults),
    custom = [],
    timer = {},
    writeTimer
  const invoke = (action, args = {}) => bridge.command(action, args).catch((e) => toast(String(e)))
  const on = (event, fn) => bridge.listen('audio:' + event, ({ payload: p }) => fn(p))
  const active = () => timer.end || timer.until > Date.now()
  const options = (pairs, value) =>
    pairs
      .map(([k, v]) => `<option value="${esc(k)}" ${value === k ? 'selected' : ''}>${esc(v)}</option>`)
      .join('')
  const check = (key, text) =>
    `<label><input type="checkbox" data-setting="${key}" ${prefs[key] ? 'checked' : ''}>${text}</label>`
  const badge = () => {
    $('effects').innerHTML = icon('effects')
    $('effects').classList.toggle('on', !!(prefs.enabled || prefs.lufs || prefs.fade || prefs.device))
    $('sleep').classList.toggle('on', !!active())
    let remain = active()
      ? timer.end
        ? '曲终'
        : Math.ceil((timer.until - Date.now()) / 60000) + '分'
      : ''
    $('sleep').innerHTML = icon('clock', 17) + (remain ? '<small>' + remain + '</small>' : '')
    $('sleep').title = remain
      ? '睡眠定时 · ' + remain + '后' + (timer.exit ? '退出' : '暂停')
      : '睡眠定时'
  }
  function flush() {
    if (writeTimer === undefined) return
    clearTimeout(writeTimer)
    writeTimer = undefined
    localSave('audioPrefs', prefs)
  }
  function persist() {
    clearTimeout(writeTimer)
    writeTimer = setTimeout(flush, 120)
  }
  function apply() {
    invoke('settings', prefs)
    badge()
    persist()
    changed?.()
  }
  const devices = async () => {
    const select = $('outputDevice')
    if (!select) return
    const items = await invoke('devices')
    if (!select.isConnected) return
    select.innerHTML = options(
      [['', '跟随系统默认'], ...(items || []).map((d) => [d.id, d.name + (d.default ? ' · 默认' : '')])],
      prefs.device,
    )
  }
  async function init() {
    await Promise.all([
      on('notice', toast),
      on('cancelled', () => transport.cancelPreload()),
      on('device', (id) => {
        prefs.device = id
        persist()
        devices()
        badge()
      }),
      on('devices', devices),
      on('disconnected', (msg) => {
        transport.cancelPreload()
        prefs.device = ''
        persist()
        devices()
        badge()
        toast(msg)
      }),
      on('timer', (v) => {
        timer = v
        badge()
        if (timer.end) transport.cancelPreload()
      }),
      on('sleep', (p) => {
        savePosition()
        if (!p.exit) toast('睡眠定时结束，已暂停播放')
      }),
    ])
    const [stored, saved] = await Promise.all([localRead('audioPrefs'), localRead('eqPresets')])
    if (Array.isArray(stored?.bands) && stored.bands.length === 10) prefs = { ...prefs, ...stored }
    custom = Array.isArray(saved) ? saved.filter((p) => p?.bands?.length === 10) : []
    badge()
    await invoke('settings', prefs)
    setInterval(badge, 10000)
  }
  function sleep() {
    modal(
      '睡眠定时',
      `<div id="sleepPanel">
    <p id="sleepStatus">${active() ? $('sleep').title : '倒计时最后 10 秒渐弱。选择「播完当前歌曲」会保留完整尾奏。'}</p>
    <div class="durations">${[15, 30, 45, 60].map((m) => btn('setTimer', m + ' 分钟', '', 'alt', 'data-time="' + m + '"')).join('')}</div>
    <form id="customTimer" class="timerLine"><label>自定义 <input type="number" id="minutes" min="1" max="1440" step="1" value="20"> 分钟</label><button class="btn solid" type="submit">开始定时</button></form>
    <div class="timerLine"><label>到点后 <select id="onSleep">${options(
      [
        ['pause', '暂停播放'],
        ['exit', '退出音桥'],
      ],
      timer.exit ? 'exit' : 'pause',
    )}</select></label>
    ${btn('setTimer', '播完当前歌曲', '', 'alt', 'data-time="end" ' + (playing() && transport.info ? '' : 'disabled'))}</div>
    ${active() ? '<div class="actions">' + btn('stopTimer', '取消定时', '') + btn('extendTimer', '延长 10 分钟', '', 'solid') + '</div>' : ''}</div>`,
    )
    $('customTimer').onsubmit = (e) => {
      e.preventDefault()
      setTimer({ act: 'setTimer' })
    }
    $('onSleep').onchange = () => {
      if (!active()) return
      timer = { ...timer, exit: $('onSleep').value === 'exit' }
      invoke('timer', timer)
      badge()
      if ($('sleepStatus')) $('sleepStatus').textContent = $('sleep').title
      toast('已更新 · ' + $('sleep').title)
    }
  }
  function setTimer({ act, time: choice }) {
    let until = 0,
      end = false
    if (act === 'extendTimer')
      until =
        (timer.end
          ? Date.now() + Math.max(0, transport.duration - transport.time) * 1000
          : Math.max(timer.until, Date.now())) + 600000
    else if (act === 'setTimer') {
      if (choice === 'end') end = true
      else {
        const mins = Number(choice || $('minutes').value)
        if (!Number.isInteger(mins) || mins < 1 || mins > 1440)
          return toast('请输入 1 到 1440 之间的整数分钟')
        until = Date.now() + mins * 60000
      }
    }
    timer = { until: Math.round(until), end, exit: (end || until > 0) && $('onSleep').value === 'exit' }
    invoke('timer', timer)
    badge()
    hide()
    toast(active() ? $('sleep').title : '已取消睡眠定时')
  }
  const db = (v) => (v > 0 ? '+' : '') + v
  function paintRange(el) {
    const pct = ((+el.value + 12) / 24) * 100
    el.style.setProperty('--low', Math.min(50, pct) + '%')
    el.style.setProperty('--high', Math.max(50, pct) + '%')
  }
  function paintEq() {
    const root = $('effectsPanel')
    if (!root) return
    for (const el of root.querySelectorAll('[data-band], #preamp')) paintRange(el)
  }
  function presets() {
    const names = [...Object.keys(factory), ...custom.map((p) => p.name)]
    $('preset').innerHTML = options([['', '自定义'], ...names.map((n) => [n, n])], prefs.preset)
    updateCustom()
  }
  function updateCustom() {
    const match = custom.some((p) => p.name === prefs.preset)
    for (const el of document.querySelectorAll('[data-custom]')) el.disabled = !match
  }
  function refreshPreset() {
    $('editPreset').hidden = true
    updateCustom()
    for (const band of $('effectsPanel').querySelectorAll('[data-band]')) {
      const value = prefs.bands[band.dataset.band]
      band.value = value
      band.previousElementSibling.textContent = db(value)
      paintRange(band)
    }
    $('preamp').value = prefs.preamp
    $('preampValue').textContent = db(prefs.preamp) + ' dB'
    paintRange($('preamp'))
    for (const key of ['enabled', 'auto'])
      $('effectsPanel').querySelector('[data-setting="' + key + '"]').checked = prefs[key]
  }
  function effects() {
    modal(
      '音效与输出设备',
      `<div id="effectsPanel">
    <div class="audioRow"><label>音频输出 <select id="outputDevice" data-setting="device"><option>正在读取设备</option></select></label>
    <label>响度均衡 <select data-setting="lufs" id="lufs">${options(
      [
        [0, '关闭'],
        [-14, '标准 · −14 LUFS'],
        [-16, '柔和 · −16 LUFS'],
      ],
      prefs.lufs,
    )}</select></label></div>
    <div class="eqBox">
    <div class="audioRow">${check('enabled', '均衡器')}<select id="preset" aria-label="预设"></select>
    <div class="fill"></div>${btn('presetReset', '归零', '') + btn('presetSave', '另存为', 'plus') + btn('presetRename', '重命名', '', 'alt', 'data-custom') + btn('presetDelete', '删除', '', 'alt', 'data-custom')}</div>
    <form id="editPreset" hidden></form>
    <div class="bands">${freqs.map((f, i) => `<label title="双击滑块归零"><output>${db(prefs.bands[i])}</output><input type="range" min="-12" max="12" step="0.5" data-band="${i}" aria-label="${f} Hz" value="${prefs.bands[i]}">${f}</label>`).join('')}</div>
    <div class="audioRow"><label title="双击滑块归零">前级 <input type="range" min="-12" max="12" step="0.5" data-setting="preamp" id="preamp" value="${prefs.preamp}"><output id="preampValue">${db(prefs.preamp)} dB</output></label>
    ${check('auto', '自动防削波补偿')}</div></div>
    <div class="audioRow"><label>淡入淡出 <select data-setting="fade" id="fade">${options(
      [0, 2, 4, 6, 8, 12].map((n) => [n, n ? n + ' 秒' : '关闭']),
      prefs.fade,
    )}</select></label>
    ${check('manual', '手动切歌也启用')}${check('album', '同专辑不启用')}</div>
  </div>`,
    )
    presets()
    paintEq()
    $('editPreset').onsubmit = (e) => {
      e.preventDefault()
      edit('presetConfirm')
    }
    devices()
    $('effectsPanel').ondblclick = ({ target: t }) => {
      if (!t.matches('[data-band], #preamp')) return
      t.value = 0
      t.dispatchEvent(new Event('input', { bubbles: true }))
    }
    $('effectsPanel').oninput = ({ target: t }) => {
      const k = t.dataset.setting,
        i = t.dataset.band
      if (t.id === 'preset') {
        const p = custom.find((v) => v.name === t.value)
        prefs.preset = t.value
        if (!t.value) {
          updateCustom()
          $('editPreset').hidden = true
          persist()
          return
        }
        prefs.bands = (p?.bands || factory[t.value]).slice()
        prefs.preamp = p?.preamp || 0
        prefs.auto = p?.auto ?? true
        prefs.enabled = true
        apply()
        refreshPreset()
        return
      } else if (i !== undefined) {
        prefs.bands[i] = +t.value
        t.previousElementSibling.textContent = db(+t.value)
        paintRange(t)
      } else if (k) {
        prefs[k] = k === 'device' ? t.value : t.type === 'checkbox' ? t.checked : +t.value
        if (k === 'preamp') {
          $('preampValue').textContent = db(+t.value) + ' dB'
          paintRange(t)
        }
        if (['manual', 'album', 'fade', 'device'].includes(k)) transport.cancelPreload()
      } else return
      if (i !== undefined || k === 'preamp' || k === 'auto') {
        prefs.preset = ''
        prefs.enabled = true
        document.querySelector('[data-setting=enabled]').checked = true
        presets()
      }
      apply()
    }
  }
  function edit(act) {
    if (act === 'presetReset') {
      prefs.bands = factory['原声'].slice()
      prefs.preamp = 0
      prefs.preset = '原声'
      apply()
      presets()
      refreshPreset()
      return
    }
    const div = $('editPreset')
    if (act === 'presetConfirm') {
      const op = div.dataset.op,
        name = $('presetName')?.value.trim(),
        i = custom.findIndex((p) => p.name === prefs.preset)
      if (
        op !== 'presetDelete' &&
        (!name ||
          Object.hasOwn(factory, name) ||
          custom.some((p, n) => p.name === name && (op !== 'presetRename' || i !== n)))
      )
        return toast('请填写未使用的预设名')
      if (op === 'presetSave')
        custom.push({ name, bands: prefs.bands.slice(), preamp: prefs.preamp, auto: prefs.auto })
      else if (i < 0) return toast('请选择自定义预设')
      else if (op === 'presetRename') custom[i].name = name
      else custom.splice(i, 1)
      prefs.preset = name || ''
      localSave('eqPresets', custom)
      persist()
      presets()
      div.hidden = true
    } else if (act === 'presetCancel') div.hidden = true
    else {
      div.hidden = false
      div.dataset.op = act
      div.innerHTML =
        (act === 'presetDelete'
          ? '删除「' + esc(prefs.preset) + '」？'
          : `<input id="presetName" maxlength="28" placeholder="预设名称" value="${act === 'presetRename' ? esc(prefs.preset) : ''}">`) +
        btn('presetCancel', '取消', '', 'alt', 'type="button"') +
        '<button class="btn solid" type="submit">确定</button>'
      $('presetName')?.focus()
    }
  }
  return {
    init,
    flush,
    effects,
    sleep,
    setTimer,
    edit,
    fade: (a, b, manual, mode) => (timer.end ? 0 : fadeFor(a, b, prefs, manual, mode)),
    summary: () =>
      [
        prefs.enabled ? '均衡器' + (prefs.preset ? ' (' + prefs.preset + ')' : '') : '',
        prefs.lufs ? prefs.lufs + ' LUFS' : '',
        prefs.fade ? '淡入淡出 ' + prefs.fade + ' 秒' : '',
      ]
        .filter(Boolean)
        .join(' · '),
    get seconds() {
      return prefs.fade
    },
  }
}
