/// <reference types="vitest/config" />
import { defineConfig } from 'vite'

declare const process: { env: Record<string, string | undefined> }

export const resolveBase = (
  command: 'build' | 'serve',
  env: Record<string, string | undefined> = process.env,
): string => {
  const customBase = env.VITE_BASE?.trim()
  if (customBase) {
    if (/^(https?:)?\/\//i.test(customBase)) {
      return customBase.endsWith('/') ? customBase : `${customBase}/`
    }
    const path = customBase.replace(/^\/+|\/+$/g, '')
    return path ? `/${path}/` : '/'
  }

  const repository = env.GITHUB_REPOSITORY?.trim()
  if (command === 'build' && repository) {
    const repositoryName = repository.split('/')[1]
    return repositoryName ? `/${repositoryName}/` : '/'
  }

  return '/'
}

// U1：无插件、无框架 preset。`pnpm test` 0 用例时须绿（U2/U3 之后自然有真用例）。
export default defineConfig(({ command }) => ({
  // base：dev/vitest 恒为 /；Pages 构建按仓库名推导，VITE_BASE 可显式覆盖。
  base: resolveBase(command),
  // L1：固定 dev 端口 5180，strictPort 防止被占时静默换端口（与 cli client.ts 的 8765 serveBase 探针无关）。
  server: {
    port: 5180,
    strictPort: true,
  },
  test: {
    passWithNoTests: true,
  },
}))
