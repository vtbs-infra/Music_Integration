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
export function safeImage(raw) {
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
    if (u.hostname.endsWith('music.126.net')) u.searchParams.set('param', '160y160')
    return u.href
  } catch {
    return ''
  }
}
export function playbackProof(track, meta, duration, played, ended) {
  const expected = track.ms / 1000
  if (!Number.isFinite(duration) || duration <= 0 || !expected)
    return { ok: false, text: '缺少有效时长，无法核验整曲' }
  const threshold = Math.max(3, expected * 0.025)
  if (duration < expected - threshold) return { ok: false, text: '音频短于曲库时长，可能仅提供试听' }
  if (duration > expected + threshold) return { ok: false, text: '音频与曲库时长不符，未通过核验' }
  if (!ended || played < duration - 0.9) return { ok: false, text: '尚未连续播完整首歌曲' }
  if (track.vip && !meta.authorized) return { ok: false, text: '未核实登录状态，无法验证会员播放' }
  return { ok: true, text: track.vip ? '带 VIP 标记的原平台歌曲已完整播放' : '原平台歌曲已完整播放' }
}
