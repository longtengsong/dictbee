# DictBee E2E 自验收

零依赖浏览器自动化：Chromium headless shell + Chrome DevTools Protocol（CDP 原生 WebSocket，不需要 playwright npm 包）。
种子数据直接写 IndexedDB（不依赖视频解析耗时），交互走真实 CDP Input 事件，断言看 DOM + IndexedDB + 导航。

## 运行

```bash
# 1. 起服务（独立 screen 会话防进程被回收）
screen -dmS dictbee-web bash -c 'cd web && node node_modules/vite/bin/vite.js --host 0.0.0.0 --port 5180 --strictPort'
screen -dmS dictbee-serve bash -c 'cd cli && .venv/bin/dictbee-serve --port 8765'

# 2. 跑自验收
node e2e/acceptance.mjs

# 3. 跑冒烟（不用种子，纯路由 + 截图）
node e2e/cdp.mjs
```

## 覆盖范围（9 组 44 用例）

| 组 | 屏 | 用例数 | 测什么 |
|---|---|---|---|
| **A** 启动路由 | 全局 | 4 | #view 容器、title、#/home / #/import 路由、未知路由回退 |
| **B** 种子+素材库 | S1 home | 3 | IndexedDB 种子写入、卡片文件名（去扩展）、待核对徽章 |
| **C** 听写·逐词 ★ | S5 | 15 | 槽位数（=归一化 token 数）、H2/H3/H4/交卷/变速/重播按钮、遮罩面板、slot-input 非只读、**对→slot-ok 绿**、**错→slot-bad 红**、**跳过→slot-miss**、**H2 预填首字母**、**H3 揭示→slot-ok+mark**、**交卷→跳判定（含确认条二次确认）** |
| **D** 判定 | S6 | 7 | title、答案文本、槽位回顾渲染、判定横幅、「答案有错」入口、重播/继续、下一句导航 |
| **E** 复盘 | S7 | 5 | 成绩分布、一次过率、错词本、存储状态 |
| **F** 句单编辑 | U10 | 3 | 4 句列表、拆/并/导出/确认按钮 |
| **G** 设置 | 全局 | 3 | .settings-panel 打开、10 个开关控件、逐词/整句模式选择 |
| **H** 持久化 | IndexedDB | 2 | 刷新后课程卡仍在、segments/attempts/settings 行数不变 |
| **I** Console | 全局 | 1 | 全程无 JS 异常 |

## 关键设计决策

- **种子走 IDB 不走 UI**：绕过视频解析耗时，直接建 media+set+segments，测纯交互层
- **强制 cloze 模式**：默认是 free-text（整句），种子写入 `settings.defaultMode='cloze'` 隔离模式影响
- **CDP Input 事件**：`Input.insertText` 打字 + `Input.dispatchKeyEvent` 空格/退格，走真实键盘通道（不是 DOM value 赋值）
- **交卷确认条**：有错词时 submit 弹确认条，需二次点 `submit-force`——脚本自动处理
- **Console 过滤**：排除 favicon/manifest/网络类噪音，只抓真 JS 异常

## 截图

每次跑 `acceptance.mjs` 输出到 `e2e/shots/`（gitignore）：`B-home.png` `C-dictation.png` `D-verdict.png` `E-review.png` `F-sentences.png` `G-settings.png`
