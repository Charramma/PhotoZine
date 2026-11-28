import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { emptyProject } from './emptyProject.mjs'
import { SAMPLE_SHAPES, fixturePages, fixturePhoto } from './layoutFixture.mjs'
import {
  SHARP,
  callInEditor,
  connect,
  editorTarget,
  launchApp,
  printTarget,
  safeEvaluate,
  stopApp,
  waitFor
} from './appDriver.mjs'

/**
 * 版面视觉稿（总体设计稿 §4.1、§4.5，AGENTS.md §7.4）。
 *
 * 自动排版是 T7 的活儿，但"编辑留白"这套模板必须先给人看过才算过稿。
 * 这份工具**不做第二套排版**：它造一个真实项目（真 PNG、真派生档、真 `project.json`），
 * 让构建产物里的打印入口按随包模板渲染，再把渲染结果原样取出来写成
 * `proof/editing-white.html` —— DOM 与样式、字体、图片同源，在浏览器里打开看到的就是版面本身。
 * 观感由人在本机判定（AGENTS.md §7.4），这里只自检"能不能独立打开、
 * 有没有残留 `pzfile` 引用、页数与版面是否一致、叠加层有没有混进来"。
 *
 * PDF 侧的字体清单白名单核对（§6 第 7 步）随 T11 的 `printToPDF` 通路一起做：
 * CDP 的 `Page.printToPDF` 在 Electron 上不可用，只能走 `webContents.printToPDF`（§4.5 实测）。
 *
 * 页序列来自 `layoutFixture.mjs`（六个版式各一页），不等 T7。
 */

const OUT_DIR = path.join(process.cwd(), 'proof')
/** 评审稿只引用同目录资产，剩下任何 `pzfile://` 都说明有东西没搬进来 */
const PZFILE_SCHEME_PREFIX = 'pzfile://'

async function buildProject() {
  const root = await mkdtemp(path.join(tmpdir(), 'pz-proof-'))
  const photoDir = path.join(root, 'photos')
  const previewDir = path.join(root, 'derived', 'preview')
  const thumbDir = path.join(root, 'thumbnails')
  await mkdir(photoDir, { recursive: true })
  await mkdir(previewDir, { recursive: true })
  await mkdir(thumbDir, { recursive: true })

  const takenAt = new Date('2026-05-09T06:12:00+08:00').toISOString()
  const photos = SAMPLE_SHAPES.map((_, index) => fixturePhoto(index, takenAt))

  for (const [index, photo] of photos.entries()) {
    const shape = SAMPLE_SHAPES[index]
    // 纯色的图看不出裁切与构图，画两道斜杠当参照，槽位有没有摆正一眼看得出来
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${shape.width}" height="${shape.height}">` +
      `<rect width="100%" height="100%" fill="hsl(${shape.hue} 42% ${30 + index * 5}%)"/>` +
      `<path d="M0 0 L${shape.width} ${shape.height}" stroke="hsl(${shape.hue} 60% 78%)" stroke-width="${Math.round(shape.width / 40)}"/>` +
      `<path d="M0 ${shape.height} L${shape.width} 0" stroke="hsl(${(shape.hue + 40) % 360} 55% 62%)" stroke-width="${Math.round(shape.width / 90)}"/>` +
      `<circle cx="${shape.width / 2}" cy="${shape.height / 2}" r="${Math.round(Math.min(shape.width, shape.height) / 5)}" fill="none" stroke="hsl(${shape.hue} 70% 88%)" stroke-width="${Math.round(shape.width / 120)}"/>` +
      `</svg>`
    const png = await SHARP(Buffer.from(svg)).png().toBuffer()
    await writeFile(path.join(photoDir, photo.fileName), png)
    // 打印档随 T11 生成，视觉稿用预览档（长边 1600px，§5 的规格）
    const longEdge = Math.max(photo.displayWidth, photo.displayHeight)
    await SHARP(png)
      .resize({ width: Math.round((photo.displayWidth / longEdge) * 1600), height: Math.round((photo.displayHeight / longEdge) * 1600), fit: 'fill' })
      .jpeg({ quality: 82 })
      .toFile(path.join(previewDir, `${photo.id}.jpg`))
    await SHARP(png)
      .resize({ width: Math.round((photo.displayWidth / longEdge) * 400), height: Math.round((photo.displayHeight / longEdge) * 400), fit: 'fill' })
      .jpeg({ quality: 78 })
      .toFile(path.join(thumbDir, `${photo.id}.jpg`))
  }

  const base = emptyProject({ name: '潮汐与灯塔', subtitle: '二〇二六年春，东海沿岸七日' })
  const document = {
    ...base,
    meta: { ...base.meta, coverPhotoId: photos[0].id },
    photos,
    pages: fixturePages(photos.map((photo) => photo.id))
  }
  await writeFile(path.join(root, 'project.json'), JSON.stringify(document, null, 2), 'utf8')
  return { root, document }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const { root, document } = await buildProject()
  const app = launchApp()
  let editor = null
  let print = null
  try {
    const target = await waitFor('编辑器窗口', async () => await editorTarget())
    editor = await connect(target.webSocketDebuggerUrl)
    await waitFor('渲染进程与主进程的桥就绪', async () => ((await safeEvaluate(editor, '!!window.pz')) ? true : null))
    const opened = await callInEditor(editor, 'project:open', { root })
    if (opened?.kind !== 'opened') throw new Error(`项目打开失败：${JSON.stringify(opened).slice(0, 300)}`)

    await callInEditor(editor, 'print-window:open', { document, tier: 'preview' })
    const printWindow = await waitFor('打印窗口出现', async () => await printTarget())
    print = await connect(printWindow.webSocketDebuggerUrl)

    const ready = await waitFor('打印窗口版面就绪', async () => {
      const state = await safeEvaluate(print, `document && document.body ? ({
        pages: document.querySelectorAll('.pz-page').length,
        images: document.images.length,
        imagesLoaded: [...document.images].every((img) => img.complete && img.naturalWidth > 0),
        fontsLoaded: document.fonts.status === 'loaded' && [...document.fonts].every((face) => face.status === 'loaded'),
        faces: [...document.fonts].map((face) => face.family + ' ' + face.weight + ' ' + face.status).join(', '),
        nonPzText: [...document.querySelectorAll('.pz-text')].filter((el) => !getComputedStyle(el).fontFamily.includes('PZ Serif')).length
      }) : null`)
      return state && state.pages > 0 && state.imagesLoaded && state.fontsLoaded && state.nonPzText === 0 ? state : null
    })
    console.log(`版面就绪：${ready.pages} 页 / ${ready.images} 张图 / 字体 ${ready.faces}`)

    const dom = await print.evaluate('document.documentElement.outerHTML')
    const runtimeStyles = await print.evaluate(
      `[...document.querySelectorAll('style')].map((el) => el.textContent).join('\\n')`
    )
    const pageCss = await print.evaluate(
      `[...document.styleSheets].map((sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText).join('\\n') } catch (error) { return '/* 取不到 ' + sheet.href + ': ' + error.message + ' */' } }).join('\\n')`
    )
    const assetsDir = path.join(process.cwd(), 'out/renderer/assets')
    const builtCss = []
    for (const name of await readdir(assetsDir)) {
      if (name.startsWith('print-') && name.endsWith('.css')) builtCss.push(await readFile(path.join(assetsDir, name), 'utf8'))
    }

    // 评审稿的字体与图片改成同目录相对路径：版面本身仍走 `pzfile`，只有这份离线稿需要能独自打开
    await mkdir(path.join(OUT_DIR, 'fonts'), { recursive: true })
    await mkdir(path.join(OUT_DIR, 'images'), { recursive: true })
    const fontDir = path.join(process.cwd(), 'resources/fonts')
    for (const file of await readdir(fontDir)) {
      if (file.endsWith('.woff2')) await copyFile(path.join(fontDir, file), path.join(OUT_DIR, 'fonts', file))
    }

    const previewDir = path.join(root, 'derived', 'preview')
    const copied = new Set()
    const copyQueue = []
    const rewritten = String(dom)
      .replace(/pzfile:\/\/project\/derived\/preview\/[^"'\\)]+/g, (url) => {
        const file = decodeURIComponent(url.split('/').pop())
        if (!copied.has(file)) {
          copied.add(file)
          copyQueue.push(copyFile(path.join(previewDir, file), path.join(OUT_DIR, 'images', file)))
        }
        return `images/${file}`
      })
      .replace(/pzfile:\/\/app\/resources\/fonts\/[^"'\\)]+/g, (url) => `fonts/${url.split('/').pop()}`)
    await Promise.all(copyQueue)

    const css = `${builtCss.join('\n')}\n${pageCss}\n${runtimeStyles}`
      .replace(/pzfile:\/\/app\/resources\/fonts\//g, 'fonts/')
      .replace(/url\("?(?:\.\.\/)+assets\//g, 'url(./')
    // 打印入口的 DOM 原样搬进评审稿：只换 body，样式与结构一律不改
    const body = String(rewritten).replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '')

    // 评审稿的可独立打开性：不留 `pzfile` 引用、引用的字体与图片都在同目录、页数与版面一致、
    // 打印入口里没有编辑器叠加层。字体在版面里的实际生效家族由上面的就绪探测把住，
    // PDF 侧的字体清单核对（§6 第 7 步）随 T11 的 `printToPDF` 通路一起做
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>编辑留白 · 版面视觉稿</title>
<style>
${css}
/* 评审稿专用：页与页之间留缝，滚动浏览；打印媒体下的规则仍由上面的 print.css 决定 */
@media screen { body { background: #6d6a66; margin: 24px; } .pz-page { margin: 0 auto 24px; box-shadow: 0 2px 12px rgba(0,0,0,.35); } }
</style></head><body>${body}</body></html>`
    const artifact = path.join(OUT_DIR, 'editing-white.html')
    await writeFile(artifact, html, 'utf8')

    const problems = []
    if (html.includes(PZFILE_SCHEME_PREFIX)) problems.push('评审稿里仍残留 pzfile 引用')
    const referenced = [...html.matchAll(/(?:src|href)="((?:fonts|images)\/[^"]+)"/g)].map((match) => match[1])
    referenced.push(...[...html.matchAll(/url\((?:"|')?((?:fonts|images)\/[^)"']+)/g)].map((match) => match[1]))
    for (const reference of new Set(referenced)) {
      const file = path.join(OUT_DIR, reference)
      if ((await stat(file).catch(() => null)) === null) problems.push(`引用的资产不存在：${reference}`)
    }
    const pageCount = (html.match(/class="[^"]*\bpz-page\b/g) ?? []).length
    if (pageCount !== ready.pages) problems.push(`稿子里 ${pageCount} 页，版面渲染了 ${ready.pages} 页`)
    // 只查 body：print.css 里那条 `.pz-editor-only{display:none}` 规则本就该随稿子带上，
    // 要防的是**节点**混进版面，不是字符串出现在样式里
    if (body.includes('pz-editor-only')) problems.push('评审稿里混进了编辑器叠加层')
    if (problems.length > 0) throw new Error(`评审稿自检未通过：\n  ${problems.join('\n  ')}`)

    console.log(`评审稿：${artifact}`)
    console.log(`  ${pageCount} 页 · ${referenced.length} 处同目录资产引用 · 全部字体为 ${ready.faces}`)
    console.log(`  图片 ${copied.size} 张已拷到 proof/images，字体已拷到 proof/fonts`)
  } finally {
    print?.close()
    editor?.close()
    stopApp(app)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

await main()
