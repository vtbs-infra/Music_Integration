const paths = {
  minimize: '<path d="M4 12h16"/>',
  maximize: '<rect x="4" y="4" width="16" height="16" rx="1"/>',
  restore: '<rect x="4" y="8" width="12" height="12" rx="1"/><path d="M8 8V4h12v12h-4"/>',
  manage: '<path d="m3 6 2 2 4-5M12 6h9M3 13l2 2 4-5M12 13h9M4 20h17"/>',
  more: '<path d="M5 12h.1M12 12h.1M19 12h.1" stroke-width="3.5"/>',
  lyric:
    '<rect x="3" y="3" width="18" height="18" rx="4.5"/><text x="12" y="16.1" text-anchor="middle" fill="currentColor" stroke="none" font-size="11.5" font-weight="650" font-family="Microsoft YaHei UI, Segoe UI, sans-serif">词</text>',
  local:
    '<path d="M3 19V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z M14 15v-5l3 1"/><ellipse cx="12" cy="15.5" rx="2" ry="1.5"/>',
  effects:
    '<path d="M5 3v3m0 4v11m7-18v11m0 4v3m7-18v5m0 4v9"/><circle cx="5" cy="8" r="2"/><circle cx="12" cy="16" r="2"/><circle cx="19" cy="10" r="2"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  home: '<circle cx="12" cy="12" r="9"/><path d="m16 8-2.6 5.4L8 16l2.6-5.4z"/>',
  library: '<path d="M4 4v16M9 4v16m5-15 5 14"/>',
  heart:
    '<path d="M20 5.7a5 5 0 0 0-7.2 0l-.8.8-.8-.8A5.1 5.1 0 1 0 4 13l8 7.5 8-7.5a5.2 5.2 0 0 0 0-7.3Z"/>',
  log: '<rect x="4" y="4" width="16" height="17" rx="3"/><path d="M8 2v4m8-4v4m-8 5h8m-8 5h5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="9"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 5 5"/>',
  sync: '<path d="M3 11a9 9 0 0 1 15-5l2 2m0-5v5h-5m6 5a9 9 0 0 1-15 5l-2-2m0 5v-5h5"/>',
  login:
    '<path d="M4 9V5a1 1 0 0 1 1-1h4m6 0h4a1 1 0 0 1 1 1v4m0 6v4a1 1 0 0 1-1 1h-4m-6 0H5a1 1 0 0 1-1-1v-4m1-3h14"/>',
  play: '<path d="M6.5 4.8a1 1 0 0 1 1.6-.8l11 7.1a1 1 0 0 1 0 1.8L8.1 20a1 1 0 0 1-1.6-.8Z" fill="currentColor"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  prev: '<path d="M5 5v14"/><path fill="currentColor" d="M18 5 7 12l11 7Z"/>',
  next: '<path d="M19 5v14"/><path fill="currentColor" d="M6 5l11 7-11 7Z"/>',
  queue: '<path d="M3 5h17M3 11h10M3 17h7m6-4 5 3.5-5 3.5Z"/>',
  mode: '<path d="m15 2 4 4-4 4M3 11V9q0-3 3-3h13M9 22l-4-4 4-4m12-1v2q0 3-3 3H5"/>',
  repeat: '<path d="m16 3 3 3-3 3M3 12V9q0-3 3-3h13M8 21l-3-3 3-3m13-3v3q0 3-3 3H5m5-7 2-1v4"/>',
  shuffle:
    '<path d="M3 6h2c5 0 8 12 12 12h4l-3-3m0 6 3-3M3 18h2c2 0 3-1 5-4m4-5c1-2 2-3 4-3h3l-3-3m0 6 3-3"/>',
  volume: '<path d="M11 4 6 9H3v6h3l5 5Zm4 4a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  mute: '<path d="M11 4 6 9H3v6h3l5 5Zm5 5 6 6m-6 0 6-6"/>',
  note: '<path d="M9 17V6l11-3v11M9 10l11-3"/><ellipse cx="6" cy="17.5" rx="3" ry="2.5"/><ellipse cx="17" cy="14.5" rx="3" ry="2.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="m6 6 12 12m0-12L6 18"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6Z"/>',
  equal:
    '<g class="eqBars" stroke-width="2.6"><path d="M4 9v6"/><path d="M9 5v14"/><path d="M14 8v8"/><path d="M19 6v12"/></g>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.4"/><path d="M6 12a6 6 0 0 1 6-6m0 12a6 6 0 0 0 6-6"/>',
  add: '<path d="M3 5h16M3 11h9M3 17h6m8-5v9m-4.5-4.5h9"/>',
  trash: '<path d="M3 6h18m-15 0 1 14h10l1-14m-8 4v6m4-6v6M9 6V3h6v3"/>',
  ne: '<path d="M13.5 4.5c-3 .9-3.8 4.2-2 6.5 2 2.7.3 4.3-1.4 3.1-2.1-1.5.3-5.8 4.1-5.2 4.7.7 5.1 7.2.2 9.1-5.3 2.1-10.2-1.8-9.5-7.2.2-1.9 1.2-3.7 2.9-4.8"/>',
  qq: '<path d="M9.8 15V6l7-2v9" stroke-width="2.2"/><ellipse cx="7.5" cy="16.4" rx="2.8" ry="2.4" fill="currentColor"/><ellipse cx="14.6" cy="13.4" rx="2.8" ry="2.4" fill="currentColor"/>',
  kg: '<path d="M6 6v12m1-5 10-7m-7 5 8 7" stroke-width="2.7"/>',
}
export function icon(key, size = 18) {
  return (
    '<svg width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (paths[key] || '') +
    '</svg>'
  )
}
