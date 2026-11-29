// Draws the smolstat logo: rising bars on a dark tile, shaded with 4x4 Bayer
// ordered dithering on a 32x32 pixel grid, in two colors. Writes the SVG the
// dashboard uses as its favicon, plus PNGs for the README and touch icons.
//   bun scripts/logo.ts
import { deflateSync } from "node:zlib"

const size = 32
const ink = "#171717"
const mark = "#257de0"

// Threshold matrix for 4x4 ordered dithering, as fractions in (0, 1).
const bayer = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5]
].map((row) => row.map((v) => (v + 0.5) / 16))

// "bg" is the tile, "fg" the accent, "none" outside the rounded corners.
type Pixel = "none" | "bg" | "fg"

const radius = 6
const insideTile = (x: number, y: number) => {
  const cx = Math.min(Math.max(x + 0.5, radius), size - radius)
  const cy = Math.min(Math.max(y + 0.5, radius), size - radius)
  return Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= radius
}

// Bars as [left, width, top]; they all stand on the baseline.
const baseline = 26
const bars: ReadonlyArray<readonly [number, number, number]> = [
  [5, 6, 18],
  [13, 6, 12],
  [21, 6, 6]
]

// Each bar is solid at its top and dissolves toward the baseline.
const pixel = (x: number, y: number): Pixel => {
  if (!insideTile(x, y)) return "none"
  // The chart's axis, one pixel under the bars.
  if (y === baseline + 1) return x >= 5 && x < 27 ? "fg" : "bg"
  for (const [left, width, top] of bars) {
    if (x < left || x >= left + width || y < top || y >= baseline) continue
    const depth = (y - top) / (baseline - top)
    const density = 1 - 0.7 * Math.max(0, depth - 0.2) / 0.8
    return density > bayer[y % 4]![x % 4]! ? "fg" : "bg"
  }
  return "bg"
}

const grid = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => pixel(x, y)))

// One rect per horizontal run of the same color keeps the SVG small.
const runs = (color: Pixel) => {
  const rects: Array<string> = []
  grid.forEach((row, y) => {
    let x = 0
    while (x < size) {
      if (row[x] !== color) {
        x++
        continue
      }
      const start = x
      while (x < size && row[x] === color) x++
      rects.push(`M${start} ${y}h${x - start}v1h-${x - start}z`)
    }
  })
  return rects.join("")
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="${ink}" d="${runs("bg")}"/><path fill="${mark}" d="${runs("fg")}"/></svg>
`

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

// A PNG scaled up by whole pixels, so every logo pixel stays a crisp square.
const png = (out: number) => {
  const scale = out / size
  const colors = { none: [0, 0, 0, 0], bg: [...rgb(ink), 255], fg: [...rgb(mark), 255] } satisfies Record<Pixel, ReadonlyArray<number>>
  const raw = Buffer.alloc(out * (out * 4 + 1))
  for (let y = 0; y < out; y++) {
    const row = y * (out * 4 + 1)
    for (let x = 0; x < out; x++) {
      const color = colors[grid[Math.floor(y / scale)]![Math.floor(x / scale)]!]
      raw.set(color, row + 1 + x * 4)
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, "latin1"), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(Bun.hash.crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(out, 0)
  header.writeUInt32BE(out, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ])
}

await Bun.write("src/web/favicon.svg", svg)
await Bun.write("assets/logo.svg", svg)
await Bun.write("assets/logo-512.png", png(512))
await Bun.write("assets/apple-touch-icon.png", png(192))
await Bun.write("assets/logo-32.png", png(32))
console.log(`logo: ${svg.length} bytes of SVG`)
