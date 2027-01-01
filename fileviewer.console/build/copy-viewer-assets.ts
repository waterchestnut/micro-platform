import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { DEFAULT_FILE_VIEWER_CAD_RUNTIME_VERSION } from '@file-viewer/core/assets'

/**
 * file-viewer 3.x runtime-only 渲染器资产落位插件(2026-11-16 升级)。
 *
 * 3.x 不再把 pdfjs worker/cmaps/字体打进主包(1.x 一体化形态),
 * 运行时按 core 的 DEFAULT_FILE_VIEWER_*_PATH 常量从站点根 `/vendor/...` 拉取;
 * 资产文件随各 renderer npm 包发布, 本插件在 build 收尾时复制到 outDir。
 * 缺失后果: PDF 渲染 404(本升级轮浏览器实测抓到)、CJK/基础字体与 xlsx 大表 worker 降级。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = (p: string) => path.join(root, 'node_modules', '@file-viewer', p)

const FILES = [
  ['renderer-pdf/dist/vendor/pdfjs/legacy/build/pdf.worker.mjs', 'vendor/pdf/pdf.worker.mjs'],
  ['renderer-spreadsheet/dist/worker/sheet.worker.js', 'vendor/xlsx/sheet.worker.js'],
]
const DIRS = [
  ['renderer-pdf/dist/vendor/pdfjs/cmaps', 'vendor/pdf/cmaps'],
  ['renderer-pdf/dist/vendor/pdfjs/standard_fonts', 'vendor/pdf/standard_fonts'],
  ['renderer-pdf/dist/vendor/pdfjs/wasm', 'vendor/pdf/wasm'],
]

/**
 * CAD 运行时资产（@file-viewer/renderer-cad → @flyfish-dev/cad-viewer，DWG/DXF/DWF 渲染的
 * worker+WASM 三件套；libredwg-web.js 来自其依赖 @mlightcad/libredwg-web）。
 * 运行时按 core 的 DEFAULT_FILE_VIEWER_CAD_WASM_PATH=`wasm/cad/<runtime版本>/` 相对资产基址拉取
 * （2026-01-01 CAD 支持轮，core 3.4.5 常量=0.8.6，随 npm 升级漂移），缺文件=DWG 静默不可用。
 * 包目录经 createRequire 从 renderer-cad 解析（pnpm 隔离布局下无固定层级，不可硬编码路径）。
 */
function resolveDepDir(fromPkg: string, depName: string): string | null {
  try {
    const entry = path.join(root, 'node_modules', '@file-viewer', fromPkg, 'package.json')
    if (!fs.existsSync(entry)) return null
    const req = createRequire(entry)
    try {
      return path.dirname(req.resolve(`${depName}/package.json`))
    } catch {
      // 依赖包未导出 ./package.json 时回退：解析主入口后向上找包根
      let dir = path.dirname(req.resolve(depName))
      while (dir !== path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, 'package.json'))) return dir
        dir = path.dirname(dir)
      }
      return null
    }
  } catch {
    return null
  }
}

export function fileViewerAssetsPlugin(): Plugin {
  return {
    name: 'file-viewer-assets',
    apply: 'build' as const,
    closeBundle() {
      const out = path.resolve(root, 'dist')
      const missing = []
      for (const [src, dest] of FILES) {
        const s = pkg(src)
        if (!fs.existsSync(s)) { missing.push(src); continue }
        const d = path.join(out, dest)
        fs.mkdirSync(path.dirname(d), { recursive: true })
        fs.copyFileSync(s, d)
      }
      for (const [src, dest] of DIRS) {
        const s = pkg(src)
        if (!fs.existsSync(s)) { missing.push(src); continue }
        fs.cpSync(s, path.join(out, dest), { recursive: true })
      }
      // —— CAD 运行时资产 → dist/wasm/cad/<core常量版本>/（目录名必须等于运行时缺省路径段）——
      const cadVer = DEFAULT_FILE_VIEWER_CAD_RUNTIME_VERSION
      const cadDir = resolveDepDir('renderer-cad', '@flyfish-dev/cad-viewer')
      const libredwgDir = resolveDepDir('renderer-cad', '@mlightcad/libredwg-web')
      if (!cadDir || !libredwgDir) {
        this.error('[file-viewer-assets] 无法解析 CAD 渲染器依赖包目录(@flyfish-dev/cad-viewer/@mlightcad/libredwg-web)——检查 @file-viewer/renderer-cad 依赖是否在位')
      }
      const cadOut = path.join(out, 'wasm', 'cad', cadVer)
      fs.mkdirSync(cadOut, { recursive: true })
      for (const f of ['dwg-worker.js', 'dwfv-render.wasm', 'libredwg-web.wasm']) {
        const s = path.join(cadDir!, 'dist', 'wasm', f)
        if (!fs.existsSync(s)) { missing.push(`cad-viewer/dist/wasm/${f}`); continue }
        fs.copyFileSync(s, path.join(cadOut, f))
      }
      const ljs = path.join(libredwgDir!, 'dist', 'libredwg-web.js')
      if (!fs.existsSync(ljs)) missing.push('libredwg-web/dist/libredwg-web.js')
      else fs.copyFileSync(ljs, path.join(cadOut, 'libredwg-web.js'))
      try {
        const realVer = JSON.parse(fs.readFileSync(path.join(cadDir!, 'package.json'), 'utf8')).version
        if (realVer !== cadVer) {
          console.warn(`[file-viewer-assets] 提示：cad-viewer 实装版本 ${realVer} ≠ core 资产常量 ${cadVer}（已按常量目录落位；若 DWG 加载 404，核对 @file-viewer/core 与 renderer-cad 版本对偶）`)
        }
      } catch { /* 版本核验仅提示，不阻断 */ }
      if (missing.length) {
        this.error('[file-viewer-assets] 缺少渲染器资产包(检查 @file-viewer/renderer-* 依赖): ' + missing.join(', '))
      }
      console.log('[file-viewer-assets] vendor assets -> dist/vendor/')
    },
  }
}
