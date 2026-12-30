import { ActionError } from './actions.ts'

/**
 * Keeps only the picture. Phones hide the place a photo was taken in its metadata, and these are taken in sellers' homes.
 * Everything after the end of the picture goes too, because phones store extra previews there.
 */
export function cleanJpeg(data: Buffer): Buffer {
  const problem = new ActionError('That photo could not be read. Send a JPEG up to 4096 pixels wide or tall.')
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8) throw problem
  const parts = [data.subarray(0, 2)]
  let at = 2
  let sized = false
  while (at + 2 <= data.length && data[at] === 0xff) {
    const marker = data[at + 1]
    if (marker === 0xff) { at++; continue }
    if (marker === 0xd9) {
      if (!sized) break
      return Buffer.concat([...parts, data.subarray(at, at + 2)])
    }
    if (at + 4 > data.length) break
    let end = at + 2 + data.readUInt16BE(at + 2)
    if (end > data.length) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (end - at < 9) break
      const height = data.readUInt16BE(at + 5), width = data.readUInt16BE(at + 7)
      if (!height || !width || height > 4096 || width > 4096) break
      sized = true
    }
    // Picture data follows this header, up to the next real marker.
    if (marker === 0xda) while (end < data.length && !(data[end] === 0xff && data[end + 1] > 0 && data[end + 1] < 0xff && (data[end + 1] < 0xd0 || data[end + 1] > 0xd7))) end++
    const label = data.toString('latin1', at + 4, at + 15)
    const metadata = marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && !/^(JFIF\0|ICC_PROFILE|Adobe)/.test(label))
    if (!metadata) parts.push(data.subarray(at, end))
    at = end
  }
  throw problem
}
