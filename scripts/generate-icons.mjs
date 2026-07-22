import { deflateSync } from "node:zlib"
import { mkdir, writeFile } from "node:fs/promises"

const ICON_SIZES = [16, 32, 48, 128]

function crc32(buffer) {
  let value = 0xffffffff
  for (const byte of buffer) {
    value ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
    }
  }
  return (value ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const typeBytes = Buffer.from(type)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])))
  return Buffer.concat([length, typeBytes, data, checksum])
}

function createIcon(size) {
  const pixels = Buffer.alloc((size * 4 + 1) * size)
  const center = (size - 1) / 2
  const outerRadius = size * 0.39
  const innerRadius = size * 0.22
  const opening = size * 0.08

  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1)
    pixels[row] = 0
    for (let x = 0; x < size; x += 1) {
      const offset = row + 1 + x * 4
      const distance = Math.hypot(x - center, y - center)
      const isMark = distance <= outerRadius && distance >= innerRadius && x < center + opening
      pixels[offset] = isMark ? 244 : 31
      pixels[offset + 1] = isMark ? 248 : 112
      pixels[offset + 2] = isMark ? 255 : 235
      pixels[offset + 3] = 255
    }
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 6
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

export async function generateIcons(outputDirectory) {
  await mkdir(outputDirectory, { recursive: true })
  await Promise.all(
    ICON_SIZES.map((size) => writeFile(`${outputDirectory}/icon-${size}.png`, createIcon(size))),
  )
}
