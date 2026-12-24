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

## 覆盖范围（11 组 64 用例）

| 组 | 屏 | 用例数 | 测什么 |
|---|---|---|---|
| **A** 启动路由 | 全局 | 5 | #view 容器、title、#/home / #/import 路由（各 1 条）、未知路由回退 |
| **B** 种子+素材库 | S1 home | 3 | IndexedDB 种子写入、卡片文件名（去扩展）、待核对徽章 |
| **C0** 听写·槽位零重排 ★ | S5 | 10 | iPad 竖屏视口（768×1024 设备度量覆盖）整句模式逐字输入 7 字母进 3 字符槽：**首槽左缘全程恒定**（旧实现漂移 29px）、**槽宽 = 空槽公式宽**、.tw 裁切无滚动条且滚到尾部、光标可见；结束清除视口覆盖并恢复 cloze |
| **C1** 听写·整句无拇指区 ★ | S5 | 8 | 整句模式 `.session.no-thumb` 存在、**.thumb-zone 不可见**、无 检查/重写/下一句 三钮、键位提示条展示、**两行网格**（无第三行 auto）；真实键盘 **回车=判分**（输入锁定 + aria 切「已检查」）、**退格=重写**（回编辑态、定位首个未过槽）；同视口两模式对照 **作答带高度多吃到拇指行**（367 vs 271+96）；逐词模式对照 .thumb-zone 可见 + 四钮在 + 无 no-thumb；结束恢复 cloze |
| **C** 听写·逐词 ★ | S5 | 17 | 槽位数（=归一化 token 数）、H2/H3/H4/交卷/变速/重播按钮、**拇指区保留（.thumb-zone 可见、四钮在、无 no-thumb）**、区域遮挡层存在 + 全屏遮罩面板已删（无 maskRect = 不遮挡）、slot-input 非只读、**对→slot-ok 绿**、**错→slot-bad 红**、**跳过→slot-miss**、**H2 预填首字母**、**H3 揭示→slot-ok+mark**、**交卷→跳判定（含确认条二次确认）** |
| **D** 判定 | S6 | 7 | title、答案文本、槽位回顾渲染、判定横幅、「答案有错」入口、重播/继续、下一句导航 |
| **E** 复盘 | S7 | 5 | 成绩分布、一次过率、错词本、存储状态 |
| **F** 句单编辑 | U10 | 3 | 4 句列表、拆/并/导出/确认按钮 |
| **G** 设置 | 全局 | 3 | .settings-panel 打开、10 个开关控件、逐词/整句模式选择 |
| **H** 持久化 | IndexedDB | 2 | 刷新后课程卡仍在、segments/attempts/settings 行数不变 |
| **I** Console | 全局 | 1 | 全程无 JS 异常 |

## 关键设计决策

- **种子走 IDB 不走 UI**：绕过视频解析耗时，直接建 media+set+segments，测纯交互层
- **强制 cloze 模式**：默认是 free-text（整句），种子写入 `settings.defaultMode='cloze'` 隔离模式影响
- **槽位零重排守卫（C0）**：`Emulation.setDeviceMetricsOverride` 模拟 768 宽 iPad 竖屏，切 free-text 后逐字 `Input.insertText`，每字后量首槽 `getBoundingClientRect().left/width` 断言恒定；用例结束 `clearDeviceMetricsOverride` 并把 defaultMode 写回 cloze，不影响 C 组
- **整句无拇指区守卫（C1）**：同一视口下整句/逐词各进一次听写页，读 `getComputedStyle(.session).gridTemplateRows` 量作答带行高——整句模式应比逐词模式多出恰好一个拇指行；模式切换走 IDB 直写 + **about:blank 再导航强制整页重载**（同 URL 只换 hash 不重载，旧页输入缓冲会残留）；键盘用例只走判分→重写，不落 attempts
- **CDP Input 事件**：`Input.insertText` 打字 + `Input.dispatchKeyEvent` 空格/退格，走真实键盘通道（不是 DOM value 赋值）
- **交卷确认条**：有错词时 submit 弹确认条，需二次点 `submit-force`——脚本自动处理
- **Console 过滤**：排除 favicon/manifest/网络类噪音，只抓真 JS 异常

## 截图

每次跑 `acceptance.mjs` 输出到 `e2e/shots/`（gitignore）：`B-home.png` `C0-slots.png` `C1-freetext.png` `C-dictation.png` `D-verdict.png` `E-review.png` `F-sentences.png` `G-settings.png`
