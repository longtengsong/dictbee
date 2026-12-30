/**
 * 媒体内容指纹（契约 media.fileHash 口径）：≤ 4 MiB 整文件摘要；
 * 更大文件用 sizeLe64 || 头/中/尾 1 MiB 抽样。与 CLI 句单 media.fileHash 同规则。
 */

/** ≤ 该字节数走整文件；与 cli/dictbee_cli/contract.py 同值。 */
export const HASH_WHOLE_FILE_BYTES = 4 * 1024 * 1024
/**
 * 旧句单整文件核对要把整个 blob 读进渲染进程；超过该上限不核对，
 * 直接保留指纹警告并说明。
 */
export const LEGACY_WHOLE_HASH_MAX_BYTES = 256 * 1024 * 1024
export const HASH_SAMPLE_BYTES = 1024 * 1024
export const HASH_PREFIX = 'sha256:'

export const isSampleFingerprint = (sizeBytes: number): boolean => sizeBytes > HASH_WHOLE_FILE_BYTES

const bytesToHex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

let hashUnavailableWarned = false

/** 大文件抽样指纹：sizeLe64 || 头 1MiB || 中间 1MiB || 尾 1MiB；小文件整文件参与摘要。 */
async function sampleFileBytes(file: Blob): Promise<ArrayBuffer> {
  const [head, middle, tail] = await Promise.all([
    file.slice(0, HASH_SAMPLE_BYTES).arrayBuffer(),
    file
      .slice(Math.floor((file.size - HASH_SAMPLE_BYTES) / 2), Math.floor((file.size - HASH_SAMPLE_BYTES) / 2) + HASH_SAMPLE_BYTES)
      .arrayBuffer(),
    file.slice(file.size - HASH_SAMPLE_BYTES).arrayBuffer(),
  ])
  const sizePrefix = new ArrayBuffer(8)
  new DataView(sizePrefix).setBigUint64(0, BigInt(file.size), true)
  const bytes = new Uint8Array(sizePrefix.byteLength + head.byteLength + middle.byteLength + tail.byteLength)
  bytes.set(new Uint8Array(sizePrefix), 0)
  bytes.set(new Uint8Array(head), sizePrefix.byteLength)
  bytes.set(new Uint8Array(middle), sizePrefix.byteLength + head.byteLength)
  bytes.set(new Uint8Array(tail), sizePrefix.byteLength + head.byteLength + middle.byteLength)
  return bytes.buffer
}

/** 内容指纹（契约 media.fileHash 口径）；非安全来源无 subtle → undefined + console.warn 一次。 */
export async function computeFileHash(file: Blob): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    if (!hashUnavailableWarned) {
      hashUnavailableWarned = true
      console.warn('[dictbee] 非安全来源无法计算内容指纹，按文件名 + 时长去重')
    }
    return undefined
  }
  const data = file.size <= HASH_WHOLE_FILE_BYTES
    ? await file.arrayBuffer()
    : await sampleFileBytes(file)
  const digest = await subtle.digest('SHA-256', data)
  return `${HASH_PREFIX}${bytesToHex(digest)}`
}

/** 整文件 SHA-256（仅用于核对 M2.6 前 CLI 的整文件哈希句单）；无 subtle → undefined；读失败向上抛。 */
export async function wholeFileHash(file: Blob): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return undefined
  const digest = await subtle.digest('SHA-256', await file.arrayBuffer())
  return `${HASH_PREFIX}${bytesToHex(digest)}`
}
