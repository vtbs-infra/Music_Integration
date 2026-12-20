import { mkdirSync, writeFileSync } from 'node:fs'
// Small native icon with the same equalizer glyph used in the sidebar.
const sizes = [16, 24, 32, 48, 64, 128, 256]
const bytes = (n) => 40 + 4 * n * n + n * Math.ceil(n / 32) * 4
let offset = 6 + sizes.length * 16
const buf = Buffer.alloc(sizes.reduce((total, n) => total + bytes(n), offset))
buf[2] = 1
buf[4] = sizes.length
for (const [i, n] of sizes.entries()) {
  const dir = 6 + i * 16
  buf[dir] = buf[dir + 1] = n % 256
  buf[dir + 4] = buf[offset + 12] = 1
  buf[dir + 6] = buf[offset + 14] = 32
  buf.writeUInt32LE(bytes(n), dir + 8)
  buf.writeUInt32LE(offset, dir + 12)
  buf.writeUInt32LE(40, offset)
  buf.writeUInt32LE(n, offset + 4)
  buf.writeUInt32LE(2 * n, offset + 8)
  const pixels = offset + 40,
    stride = Math.ceil(n / 32) * 4
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let fill = 0,
        white = 0
      for (let j = 0; j < 64; j++) {
        const X = ((x + ((j % 8) + 0.5) / 8) * 64) / n - 32
        const Y = ((y + (Math.floor(j / 8) + 0.5) / 8) * 64) / n - 32
        if (Math.hypot(Math.max(Math.abs(X) - 14, 0), Math.max(Math.abs(Y) - 14, 0)) > 17) continue
        fill++
        if (
          [5, 12, 18, 10, 4].some(
            (h, i) => Math.hypot(X - (i - 2) * 10, Math.max(Math.abs(Y) - h, 0)) < 2.65,
          )
        )
          white++
      }
      if (!fill) {
        buf[pixels + n * n * 4 + y * stride + (x >> 3)] |= 128 >> x % 8
        continue
      }
      const p = pixels + (y * n + x) * 4
      for (const [k, v] of [99, 121, 11].entries())
        buf[p + k] = Math.round(v + ((255 - v) * white) / fill)
      buf[p + 3] = Math.round((255 * fill) / 64)
    }
  offset += bytes(n)
}
mkdirSync('icons', { recursive: true })
writeFileSync('icons/icon.ico', buf)
