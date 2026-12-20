import { icon } from './icons.js'
const $ = (s) => document.querySelector(s)
const button = (key) => $('[data-act="' + key + '"]')
const send = (action) => window.__TAURI__.core.invoke('overlay', { action, data: null })
const pref = { color: '#ffffff', size: 33, lang: true }
try {
  Object.assign(pref, JSON.parse(localStorage.getItem('lyricPrefs')))
} catch {}
let line = {}
function paint() {
  document.body.style.setProperty('--ink', pref.color)
  document.body.style.setProperty('--size', pref.size + 'px')
  $('#color').value = pref.color
  button('lang').classList.toggle('active', pref.lang)
  button('play').innerHTML = icon(line.paused ? 'play' : 'pause', 15)
  $('b').textContent = line.text || '音桥'
  $('small').textContent = pref.lang ? line.translation || '' : ''
}
for (const k of ['prev', 'next', 'hide']) button(k).innerHTML = icon(k === 'hide' ? 'close' : k, 15)
function save() {
  localStorage.setItem('lyricPrefs', JSON.stringify(pref))
  paint()
}
$('#color').oninput = (e) => {
  pref.color = e.target.value
  save()
}
$('main').onmousedown = (e) => {
  if (e.button === 0 && (!e.target.closest('nav') || e.target.closest('[data-act=drag]'))) send('drag')
}
$('nav').onclick = (e) => {
  const action = e.target.closest('button')?.dataset.act
  if (!action || action === 'drag') return
  if (action === 'lang') pref.lang = !pref.lang
  else if (action === 'smaller' || action === 'larger')
    pref.size = Math.max(16, Math.min(64, pref.size + (action === 'larger' ? 2 : -2)))
  else return send(action)
  save()
}
paint()
const { listen } = window.__TAURI__.event
await Promise.all([
  listen('lyrics:line', (e) => {
    line = e.payload
    paint()
  }),
  listen('lyrics:lock', (e) => document.body.classList.toggle('locked', e.payload)),
])
await send('ready')
