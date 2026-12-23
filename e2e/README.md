# DictBee E2E 自动化测试

零依赖浏览器自动化：Chromium headless shell + Chrome DevTools Protocol（CDP 原生 WebSocket，不需要 playwright npm 包）。

## 前置

- Chromium headless shell（Playwright 浏览器缓存，`~/Library/Caches/ms-playwright/chromium_headless_shell-*/`）
- DictBee web dev（:5180）与 CLI serve（:8765）已启动

## 运行

```bash
# 1. 起服务（独立 screen 会话防进程被工具回收）
screen -dmS dictbee-web bash -c 'cd web && node node_modules/vite/bin/vite.js --host 0.0.0.0 --port 5180 --strictPort'
screen -dmS dictbee-serve bash -c 'cd cli && .venv/bin/dictbee-serve --port 8765'

# 2. 跑 E2E
node e2e/cdp.mjs
```

## 覆盖（9 项）

| # | 用例 | 断言 |
|---|---|---|
| T1 | 首页加载 | title = "DictBee · 素材库"，`.home-shell` 存在 |
| T2 | 素材库空态 | 文案含「导入/新建/没有」 |
| T3 | 路由 #/import | 文件入口存在，title = "DictBee · 新建课程" |
| T4 | 未知路由 | 重定向回 `#/home` |
| T5 | 设置面板 | 按钮存在，面板可打开 |
| T6 | Console | 无 JS 异常/错误日志 |

截图输出到 `e2e/shots/`（gitignore）。
