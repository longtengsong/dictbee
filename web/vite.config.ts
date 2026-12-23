/// <reference types="vitest/config" />
import { defineConfig } from 'vite'

// U1：无插件、无框架 preset。`pnpm test` 0 用例时须绿（U2/U3 之后自然有真用例）。
export default defineConfig({
  // L1：固定 dev 端口 5180，strictPort 防止被占时静默换端口（与 cli client.ts 的 8765 serveBase 探针无关）。
  server: {
    port: 5180,
    strictPort: true,
  },
  test: {
    passWithNoTests: true,
  },
})
