import { mkdirSync, writeFileSync } from 'node:fs'
// Small native icon with the same equalizer glyph used in the sidebar.
const n = 64,
  size = 40 + n * n * 4 + (n * n) / 8,
  buf = Buffer.alloc(22 + size)
const u = (i, v) => buf.writeUInt32LE(v, i)
buf[2] = 1
buf[4] = 1
buf[6] = n
buf[7] = n
buf[10] = 1
buf[12] = 32
u(14, size)
u(18, 22)
u(22, 40)
u(26, n)
u(30, n * 2)
buf[34] = 1
buf[36] = 32
for (let y = 0; y < n; y++)
  for (let x = 0; x < n; x++) {
    const X = x - 31.5,
      Y = y - 31.5
    if (Math.hypot(Math.max(Math.abs(X) - 16, 0), Math.max(Math.abs(Y) - 16, 0)) > 15) continue
    const white = [5, 12, 18, 10, 4].some(
      (h, i) => Math.hypot(X - (i - 2) * 10, Math.max(Math.abs(Y) - h, 0)) < 3.2,
    )
    u(62 + ((n - 1 - y) * n + x) * 4, white ? 0xffffffff : 0xff077961)
  }
mkdirSync('icons', { recursive: true })
writeFileSync('icons/icon.ico', buf)
