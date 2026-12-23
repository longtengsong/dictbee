import './styles/tokens.css'
import './styles/app.css'
import './styles/screens/home.css'
import { startRouter, type Route } from './router'
import { captureInstallPrompt } from './screens/a2hs'
import { resetBar } from './screens/app-bar'
import { initSettingsPanel } from './screens/settings-panel'
import { homeView } from './screens/home'
import { importScreen } from './screens/import'
import { sentencesEditScreen } from './screens/sentences-edit'
import { dictationView } from './screens/dictation'
import { verdictScreen } from './screens/verdict'
import { reviewView } from './screens/review'

// A2HS（批次 B）：beforeinstallprompt 在页面加载后数秒内即发，必须在 startRouter 前捕获，
// 否则 home 侧栏首次渲染拿不到事件，「安装到主屏幕」入口缺位。
captureInstallPrompt()

const ROUTES: Route[] = [
  { pattern: '/home', title: '素材库', view: homeView },
  { pattern: '/import', title: '新建课程', view: importScreen },
  // 裸 #/dictation（无 setId）不再有路由：U1 占位屏已删，落 router 未知路由回退 → 重定向 #/home
  { pattern: '/dictation/:setId', title: '听写', view: dictationView },
  // U11 复盘「跳回原句 / 错句重练」的定位路由：segId 命中该句，无效时屏内回退首个非终态句
  { pattern: '/dictation/:setId/:segId', title: '听写', view: dictationView },
  { pattern: '/verdict/:setId/:attemptId', title: '判定', view: verdictScreen },
  { pattern: '/sentences/:setId', title: '句单核对', view: sentencesEditScreen },
  { pattern: '/review/:setId', title: '复盘', view: reviewView },
]

// §7.2：dev-player 路由仅 dev build 注入（动态 import，产物 DCE 不打包）
if (import.meta.env.DEV) {
  const { devPlayerView } = await import('./screens/dev-player')
  ROUTES.push({ pattern: '/dev/player', title: '播放控制器 Dev', view: devPlayerView })
  // B2 验收屏：FreeTextInput 整句模式（同 dev/player 口径，dev 路径不进产品路由；B3 接线后可撤）
  const { devFreeTextView } = await import('./screens/dev-free-text')
  ROUTES.push({ pattern: '/dev/free-text', title: '整句输入 Dev', view: devFreeTextView })
}

const view = document.getElementById('view')
if (!view) throw new Error('#view 容器缺失：index.html 壳不完整')
startRouter(view, ROUTES, resetBar) // 路由切换先清壳 app-bar 槽位（单顶栏统一，收尾批次 A）
initSettingsPanel() // 顶栏齿轮 → 设置面板（D6/D9/归一化规则/循环/自动重播，改动即存）
