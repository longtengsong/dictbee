import './styles/tokens.css'
import './styles/app.css'
import './styles/screens/home.css'
import { startRouter, type Route } from './router'
import { resetBar } from './screens/app-bar'
import { initSettingsPanel } from './screens/settings-panel'
import { homeView } from './screens/home'
import { importScreen } from './screens/import'
import { sentencesEditScreen } from './screens/sentences-edit'
import { dictationView } from './screens/dictation'
import { reviewView } from './screens/review'

const ROUTES: Route[] = [
  { pattern: '/home', title: '素材库', view: homeView },
  { pattern: '/import', title: '新建课程', view: importScreen },
  // 裸 #/dictation（无 setId）不再有路由：落 router 未知路由回退 → 重定向 #/home
  { pattern: '/dictation/:setId', title: '听写', view: dictationView },
  // 复盘「跳回原句 / 错句重练」的定位路由：segId 命中该句，无效时屏内回退首个未完成句
  { pattern: '/dictation/:setId/:segId', title: '听写', view: dictationView },
  { pattern: '/sentences/:setId', title: '句单核对', view: sentencesEditScreen },
  { pattern: '/review/:setId', title: '复盘', view: reviewView },
]

// §A.2：dev-player 是批 1–2 手工验收工具，保留注册到批 3；旧整句 dev 屏与旧判定屏已删。
if (import.meta.env.DEV) {
  const { devPlayerView } = await import('./screens/dev-player')
  ROUTES.push({ pattern: '/dev/player', title: '播放控制器 Dev', view: devPlayerView })
}

const view = document.getElementById('view')
if (!view) throw new Error('#view 容器缺失：index.html 壳不完整')
startRouter(view, ROUTES, resetBar) // 路由切换先清壳 app-bar 槽位
initSettingsPanel() // 顶栏齿轮 → 设置面板；播放/判定/数据设置改动即存
