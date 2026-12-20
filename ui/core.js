export const same = (a, b) => !!(a && b && a.id === b.id && a.source === b.source)
export function merge(rows) {
  const out = []
  for (let i = 0; i < Math.max(0, ...rows.map((row) => row.length)); i++) {
    for (const row of rows) if (row[i]) out.push(row[i])
  }
  return out
}
export function duration(value) {
  if (!Number.isFinite(value) || value < 0) return '--:--'
  return [Math.floor(value / 60), Math.floor(value % 60)]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}
export function safeImage(raw, size = 160) {
  try {
    const u = new URL(raw)
    if (!/^(https?:)$/.test(u.protocol) || u.username || u.password || u.port) return ''
    if (
      !/(^|\.)(music\.126\.net|music\.163\.com|gtimg\.cn|qpic\.cn|kugou\.com|kugou\.cn)$/i.test(
        u.hostname,
      )
    )
      return ''
    u.protocol = 'https:'
    if (u.hostname.endsWith('music.126.net')) u.searchParams.set('param', size + 'y' + size)
    return u.href
  } catch {
    return ''
  }
}
export const keyOf = (t) => (t ? t.source + ':' + t.id : '')
export function distinct(rows) {
  const seen = new Set()
  return rows.filter((t) => {
    const key = keyOf(t)
    if (!t?.id || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const timestamps = /\[(\d+):(\d{1,2})(?:[.:](\d+))?\]/g
function lyricText(raw) {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(
      /\[(?:ti|ar|al|by|offset|re|ve|length|id|hash|sign|qq|la|language|kana|tool|total):[^\]\r\n]*\]/gi,
      '',
    )
    .replace(/^\s*\{["']t["']:.*\}\s*$/gm, '')
    .trim()
}
export function parseLyrics(raw) {
  const lines = []
  const offset = Number(raw?.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0)
  for (const line of lyricText(raw).split(/\r?\n/)) {
    const text = line.replace(timestamps, '').trim()
    if (!text) continue
    for (const [, minutes, seconds, fraction] of line.matchAll(timestamps)) {
      const time = +minutes * 60 + +seconds + Number('0.' + (fraction || 0)) - offset / 1000
      lines.push({ time: Math.max(0, time), text })
    }
  }
  return lines.sort((a, b) => a.time - b.time)
}

// Align by time instead of row number. Platforms can omit instrumental lines or credits.
export function lyricView(value) {
  const { lrc, trans } = typeof value === 'string' ? { lrc: value } : value || {}
  const lines = parseLyrics(lrc),
    translated = parseLyrics(trans)
  if (!lines.length) {
    const original = lyricText(lrc).replace(timestamps, '').trim()
    if (!original && translated.length) return { lines: translated, text: '' }
    const plain = [
      ...new Set([original, lyricText(trans).replace(timestamps, '').trim()].filter(Boolean)),
    ]
    return { lines: [], text: plain.join('\n\n') }
  }
  let cursor = 0
  for (const translation of translated) {
    while (
      cursor + 1 < lines.length &&
      Math.abs(lines[cursor + 1].time - translation.time) <=
        Math.abs(lines[cursor].time - translation.time)
    )
      cursor++
    const line = lines[cursor]
    if (
      Math.abs(line.time - translation.time) <= 0.35 &&
      line.text !== translation.text &&
      !line.translation &&
      translation.text !== '//'
    )
      line.translation = translation.text
  }
  return { lines, text: translated.length ? '' : lyricText(trans).replace(timestamps, '').trim() }
}

export function filterTracks(rows, { filter = '', order = '', free = false }) {
  const needle = filter.trim().toLowerCase()
  const matches = rows.filter(
    (t) => (!free || !t.vip) && (!needle || (t.title + ' ' + t.artist).toLowerCase().includes(needle)),
  )
  if (order === 'ms') matches.sort((a, b) => a.ms - b.ms)
  if (order === 'title' || order === 'artist')
    matches.sort((a, b) => a[order].localeCompare(b[order], 'zh-CN'))
  return matches
}

// Store only catalog metadata. No account fields, signed playback URLs or arbitrary file URLs.
export function trackData(t) {
  if (typeof t === 'string' && /^soundweave:\/\/local\/[a-f0-9]{16}$/.test(t))
    t = { source: 'local', id: t.slice(-16) }
  if (t?.source === 'local') {
    if (typeof t.id !== 'string' || !/^[a-f0-9]{16}$/.test(t.id)) return null
    return {
      source: 'local',
      id: t.id,
      title: String(t.title || '本地歌曲').slice(0, 500),
      artist: String(t.artist || '未知歌手').slice(0, 500),
      album: String(t.album || '').slice(0, 500),
      ms: Number.isSafeInteger(t.ms) ? t.ms : 0,
      hasCover: t.hasCover === true,
      format: String(t.format || '').slice(0, 16),
      kbps: Number.isSafeInteger(t.kbps) ? t.kbps : 0,
    }
  }
  if (!t || !['ne', 'qq', 'kg'].includes(t.source) || !/^[\w-]{1,128}$/.test(String(t.id ?? '')))
    return null
  const row = { source: t.source, id: String(t.id), vip: t.vip === true, cover: safeImage(t.cover, 500) }
  for (const k of ['title', 'album', 'artist', 'media', 'hq', 'sq', 'hi', 'collection', 'singer'])
    row[k] = String(t[k] ?? '').slice(0, 500)
  for (const k of ['ms', 'album_id', 'audio_id'])
    row[k] = Number.isSafeInteger(t[k]) && t[k] > 0 ? t[k] : 0
  return row
}

export function encodeList(name, rows, format) {
  const songs = rows.map(trackData).filter(Boolean)
  if (format === 'json')
    return JSON.stringify(
      { name, songs: songs.map((t) => (t.source === 'local' ? 'soundweave://local/' + t.id : t)) },
      null,
      2,
    )
  const clean = (s) => s.replace(/[\r\n]/g, ' ')
  return [
    '#EXTM3U',
    '#PLAYLIST:' + clean(name),
    ...songs.flatMap((t) =>
      t.source === 'local'
        ? ['soundweave://local/' + t.id]
        : [
            `#EXTINF:${Math.round(t.ms / 1000)},${clean(t.artist)} - ${clean(t.title)}`,
            '#SOUNDWEAVE:' + JSON.stringify(t),
            `soundweave://${t.source}/${t.id}`,
          ],
    ),
  ].join('\r\n')
}
export function decodeList(raw, filename) {
  const text = raw.replace(/^\uFEFF/, '').trim()
  let name = filename.replace(/\.[^.]+$/, ''),
    songs = []
  if (/^[{[]/.test(text)) {
    const data = JSON.parse(text)
    if (typeof data.name === 'string' && data.name.trim()) name = data.name
    songs = Array.isArray(data) ? data : data.songs
  } else {
    let row = null,
      title = '',
      artist = '',
      ms = 0
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('#PLAYLIST:')) name = line.slice(10)
      if (line.startsWith('#SOUNDWEAVE:')) row = JSON.parse(line.slice(12))
      if (line.startsWith('#EXTINF:')) {
        const [seconds, ...label] = line.slice(8).split(',')
        ms = Number(seconds) * 1000
        const parts = label.join(',').split(' - ')
        artist = parts.length > 1 ? parts.shift() : ''
        title = parts.join(' - ')
      }
      if (line.startsWith('#') || !line.trim()) continue
      const match = line.match(/^soundweave:\/\/(ne|qq|kg|local)\/([\w-]+)$/)
      if (!match) throw Error('仅支持含音桥曲目标识的 M3U，无法直接播放外部链接或本地路径')
      songs.push({
        ...row,
        source: match[1],
        id: match[2],
        title: row?.title || title || match[2],
        artist: row?.artist || artist,
        ms: row?.ms || ms,
      })
      row = null
      title = ''
      artist = ''
      ms = 0
    }
  }
  if (!Array.isArray(songs) || !songs.length) throw Error('文件没有可导入的曲目')
  const rows = songs.map(trackData)
  if (rows.some((t) => !t)) throw Error('有曲目缺少平台或编号，请检查文件')
  return { name: name.slice(0, 64), songs: distinct(rows) }
}
