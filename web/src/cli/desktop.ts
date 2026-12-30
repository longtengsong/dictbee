/** 桌面态判定：dictbee-desktop 窗口 URL 固定带 ?desktop=1（desktop.window_url）；浏览器直开 / GitHub Pages 不带。
 * 零依赖（不读 DOM、不 import 其他模块），供 client 与各 screen 共用；测试环境（无 location）恒 false。 */
export function isDesktop(): boolean {
  if (typeof location === 'undefined') return false
  return new URLSearchParams(location.search).get('desktop') === '1'
}
