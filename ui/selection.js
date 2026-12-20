import { distinct, keyOf } from './core.js'

// Use the whole filtered list, including rows not yet rendered by "显示更多".
export class TrackSelection {
  keys = new Set()
  anchor = null

  reconcile(rows) {
    const visible = new Set(rows.map(keyOf))
    for (const key of this.keys) if (!visible.has(key)) this.keys.delete(key)
    if (!visible.has(this.anchor)) this.anchor = null
  }

  toggle(rows, index, checked, shift) {
    const anchor = shift && this.anchor ? rows.findIndex((t) => keyOf(t) === this.anchor) : -1
    const start = anchor < 0 ? index : anchor
    for (let i = Math.min(index, start); i <= Math.max(start, index); i++) {
      const key = keyOf(rows[i])
      if (checked) this.keys.add(key)
      else this.keys.delete(key)
    }
    if (anchor < 0) this.anchor = keyOf(rows[index])
  }

  all(rows, checked) {
    this.keys = new Set(checked ? rows.map(keyOf) : [])
    this.anchor = null
  }

  invert(rows) {
    this.all(
      rows.filter((t) => !this.keys.has(keyOf(t))),
      true,
    )
  }

  selected(rows) {
    return distinct(rows.filter((t) => this.keys.has(keyOf(t))))
  }
}

// Build both sides of a move before committing the single playlists record.
export function editLocalLists(lists, rows, { from, to }) {
  if ((!from && !to) || from === to) throw Error('请选择另一张歌单')
  const source = lists.find((l) => l.id === from)
  const target = lists.find((l) => l.id === to)
  if ((from && !source) || (to && !target)) throw Error('歌单已不存在，请重新选择')
  const keys = new Set(rows.map(keyOf))
  const remaining = source?.songs.filter((t) => !keys.has(keyOf(t)))
  if (source && source.songs.length - remaining.length !== keys.size)
    throw Error('歌单已变化，请重新选择曲目')
  const merged = target ? distinct([...target.songs, ...rows]) : []
  return {
    added: target ? merged.length - target.songs.length : 0,
    lists: lists.map((l) => {
      if (l === source) return { ...l, songs: remaining }
      if (l === target) return { ...l, songs: merged }
      return l
    }),
  }
}
