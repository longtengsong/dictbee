// @ts-expect-error node:fs 无类型声明
import { readFileSync, readdirSync } from 'node:fs'
// @ts-expect-error node:path 无类型声明
import { join } from 'node:path'
// @ts-expect-error node:url 无类型声明
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 拆开写，避免本测试文件本身被简单的死入口 grep 命中。
const DEV_PLAYER_ROUTE = ['/dev/', 'player'].join('')
const DEV_PLAYER_FILE = ['dev-', 'player'].join('')
const LEGACY_TOKENS = [
  '#/verdict',
  'submit-force',
  'data-act="h2"',
  'data-act="h3"',
  'data-act="peek"',
  'given-up',
  'hintLevel',
  'hintsUsed',
  'firstTryPass',
  'defaultMode',
  'thumb-zone',
  'no-thumb',
  'maskOn',
  'autoReplay',
  DEV_PLAYER_ROUTE,
  DEV_PLAYER_FILE,
  'btn-danger-soft',
  'a2hs',
  'serviceWorker',
  'manifest.webmanifest',
  '--surface:',
  '--surface-2:',
  '--line:',
  '--accent:',
  '--accent-soft:',
] as const

const NATIVE_DIALOG = /(?<![A-Za-z0-9_$])(confirm|alert|prompt)\s*\(/
const IMPORT_SOURCE = /(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*)['"]([^'"]+)['"]/g
const SCREEN_ROLE_SUFFIXES = ['view', 'model', 'state', 'panel', 'audition', 'io']

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry: { name: string; isDirectory(): boolean }) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return walk(path)
    if (/\.test\.tsx?$/.test(entry.name)) return []
    if (/\.(?:ts|css)$/.test(entry.name)) return [path]
    return []
  })
}

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function forbiddenSource(source: string, forbidden: readonly string[]): boolean {
  return forbidden.some((item) => source === item || source.startsWith(`${item}/`))
}

function screenRoot(stem: string): string {
  return SCREEN_ROLE_SUFFIXES.reduce((root, suffix) => {
    if (root.endsWith(`.${suffix}`) || root.endsWith(`-${suffix}`)) {
      return root.slice(0, -(suffix.length + 1))
    }
    return root
  }, stem)
}

function dependencyViolations(relPath: string, source: string): string[] {
  const hits: string[] = []
  const lines = withoutComments(source).split(/\r?\n/)

  lines.forEach((line, index) => {
    IMPORT_SOURCE.lastIndex = 0
    for (const match of line.matchAll(IMPORT_SOURCE)) {
      const imported = match[1]
      const location = `${relPath}:${index + 1}`

      if (relPath.startsWith('core/')) {
        if (imported.startsWith('../')) hits.push(`${location} ${imported}`)
        continue
      }
      if (relPath.startsWith('components/')) {
        if (forbiddenSource(imported, ['../storage', '../screens', '../cli'])) {
          hits.push(`${location} ${imported}`)
        }
        continue
      }
      if (relPath.startsWith('storage/')) {
        if (forbiddenSource(imported, ['../screens', '../components', '../media', '../cli'])) {
          hits.push(`${location} ${imported}`)
        }
        continue
      }
      if (relPath.startsWith('media/')) {
        if (forbiddenSource(imported, ['../storage', '../screens', '../cli'])) {
          hits.push(`${location} ${imported}`)
          continue
        }
        if (imported.startsWith('../components/') && imported !== '../components/dialog') {
          hits.push(`${location} ${imported}`)
        }
        continue
      }
      if (relPath.startsWith('screens/') && imported.startsWith('./')) {
        const screenStem = relPath.slice('screens/'.length).replace(/\.ts$/, '')
        const importedStem = imported.slice(2).replace(/\.ts$/, '')
        if (imported !== './app-bar' && screenRoot(screenStem) !== screenRoot(importedStem)) {
          hits.push(`${location} ${imported}`)
        }
      }
    }
  })

  return hits
}

describe('legacy guard（§G.4）', () => {
  it('现行屏和全局样式不得保留旧交互 / 旧状态 API / 已删除死文件入口', () => {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const files = [...walk(join(root, 'src')), join(root, 'index.html')]
    const hits: string[] = []

    for (const file of files) {
      const source = withoutComments(readFileSync(file, 'utf8'))
      const lines = source.split(/\r?\n/)
      for (const token of LEGACY_TOKENS) {
        lines.forEach((line, index) => {
          if (line.includes(token)) hits.push(`${file}:${index + 1}: ${token}`)
        })
      }
      lines.forEach((line, index) => {
        if (NATIVE_DIALOG.test(line)) hits.push(`${file}:${index + 1}: native dialog`)
      })
    }

    expect(hits).toEqual([])
  })

  it('扫描范围包含 web/src 的 TS/CSS 与 index.html，排除测试文件', () => {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const files = walk(join(root, 'src'))
    expect(files.every((file) => /\.test\.tsx?$/.test(file) === false || !file.endsWith('legacy-guard.test.ts'))).toBe(true)
    expect(files.some((file) => file.endsWith('.css'))).toBe(true)
    expect(files.some((file) => file.endsWith('.ts'))).toBe(true)
  })

  it('依赖方向矩阵：core 保持零依赖，其余层只允许已裁决依赖', () => {
    const root = fileURLToPath(new URL('../', import.meta.url))
    const files = walk(join(root, 'src'))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('main.ts') && !file.endsWith('router.ts'))
    const hits: string[] = []

    for (const file of files) {
      const relPath = file.startsWith(root) ? file.slice(root.length).replace(/^src\//, '') : file
      const source = readFileSync(file, 'utf8')
      hits.push(...dependencyViolations(relPath, source))

      if (relPath.startsWith('core/')) {
        const body = withoutComments(source)
        ;['document.', 'indexedDB', 'fetch('].forEach((token) => {
          body.split(/\r?\n/).forEach((line, index) => {
            if (line.includes(token)) hits.push(`${relPath}:${index + 1}: ${token}`)
          })
        })
      }
    }

    expect(hits).toEqual([])
  })
})
