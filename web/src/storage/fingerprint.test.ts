import { describe, expect, it } from 'vitest'
import { computeFileHash, isSampleFingerprint, wholeFileHash } from './fingerprint'

const makePatternBytes = (size: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256
  return bytes
}

const V1 = makePatternBytes(1024)
const V2 = makePatternBytes(4 * 1024 * 1024)
const V3 = new Uint8Array(V2.length + 1)
V3.set(V2)
V3[V2.length] = 0
const V4 = makePatternBytes(5 * 1024 * 1024)

describe('媒体指纹契约向量', () => {
  it.each([
    ['V1', V1, 'sha256:785b0751fc2c53dc14a4ce3d800e69ef9ce1009eb327ccf458afe09c242c26c9'],
    ['V2', V2, 'sha256:2b07811057df887086f06a67edc6ebf911de8b6741156e7a2eb1416a4b8b1b2e'],
    ['V3', V3, 'sha256:a331d7b1e981d47911e70f7b94a5b9bddea969dbb8fc69cd5510dac15ee43b7b'],
    ['V4', V4, 'sha256:60762577f5aa110bc5acecc410b6604714273e3c6432909fcf1b7ba25dbbac45'],
  ])('%s computeFileHash', async (_id, bytes, expected) => {
    await expect(computeFileHash(new Blob([bytes]))).resolves.toBe(expected)
  })

  it('≤ 4 MiB 用整文件，> 4 MiB 用抽样规则', async () => {
    expect(isSampleFingerprint(4_194_304)).toBe(false)
    expect(isSampleFingerprint(4_194_305)).toBe(true)
    await expect(computeFileHash(new Blob([V2]))).resolves.toBe(await wholeFileHash(new Blob([V2])))
    await expect(computeFileHash(new Blob([V3]))).not.toBe(await wholeFileHash(new Blob([V3])))
  })

  it('wholeFileHash 核对旧 CLI 整文件哈希', async () => {
    await expect(wholeFileHash(new Blob([V3]))).resolves.toBe(
      'sha256:531ef95c6edca947da4eaf0d44847656d65de39c406d1cf4b2e003c112228773',
    )
  })
})
