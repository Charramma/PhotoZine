import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PDFArray, PDFDocument, PDFName, PDFStream } from 'pdf-lib'
import { emptyProject } from './emptyProject.mjs'
import { SAMPLE_SHAPES, fixturePages, sampleDescription } from './layoutFixture.mjs'
import {
  SHARP,
  callInEditor,
  connect,
  editorTarget,
  launchApp,
  printTarget,
  sleep,
  stopApp,
  waitFor
} from './appDriver.mjs'

/**
 * 冒烟验证：用构建产物以生产路径（file://）启动应用，经 CDP 断言
 * 两窗口、IPC 往返、pzfile 协议与越界拦截、打印入口版面渲染，
 * 以及导入管线在**真实项目目录 + 真实编码文件**上的落盘结果（AGENTS.md §2.2、§7.3）。
 * 视觉观感不在此判定，版面质感由模板视觉稿评审与人工确认负责。
 * 起应用与连窗口的管道在 `appDriver.mjs`，与版面视觉稿共用一份。
 */

const checks = []

function record(name, pass, detail = '') {
  checks.push({ name, pass, detail })
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const exists = async (file) => (await stat(file).catch(() => null)) !== null

/**
 * 导入管线在真实环境里走一遍：真项目文件夹（含锁与原子写）、sharp 真编码的样本、
 * 真磁盘落盘与真 `pzfile` 取图。断言只认磁盘字节与契约返回，不看界面（AGENTS.md §7.4）。
 */
async function runImportChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-import-'))
  try {
    const projectRoot = path.join(workspace, '冒烟项目')
    const cameraCard = path.join(workspace, '相机卡')
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '冒烟项目' }), null, 2),
      'utf8'
    )

    const orientedFile = path.join(cameraCard, '横拍竖显 样本.jpg')
    await SHARP({ create: { width: 400, height: 300, channels: 3, background: '#8aa6c8' } })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 80 })
      .toFile(orientedFile)
    const flatFile = path.join(cameraCard, '截图 样本.png')
    await SHARP({ create: { width: 120, height: 90, channels: 3, background: '#c8a68a' } }).png().toFile(flatFile)
    const brokenFile = path.join(cameraCard, '说明.txt')
    await writeFile(brokenFile, '这不是图片')

    const opened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    record(
      '主进程打开项目并建出目录骨架',
      opened.kind === 'opened' && (await exists(path.join(projectRoot, 'thumbnails'))),
      opened.kind ?? opened.failure ?? ''
    )

    const imported = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: [orientedFile, flatFile, brokenFile],
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    const photos = imported.photos ?? []
    const [first, second] = photos
    record(
      '整批导入：两张真图落盘，坏文件逐个报错不阻断',
      imported.kind === 'imported' &&
        photos.length === 2 &&
        imported.failures.length === 1 &&
        imported.failures[0].sourceFile === brokenFile,
      `${photos.length} 张 / ${imported.failures?.length ?? 0} 失败 / ${imported.failure ?? ''}`
    )

    const sourceBytes = await readFile(orientedFile)
    record(
      'photos/ 里的原图与源文件哈希一致、字节相同（永不改写）',
      first?.hash === sha256(sourceBytes) &&
        first?.fileName === path.basename(orientedFile) &&
        (await readFile(path.join(projectRoot, 'photos', first?.fileName ?? '×')).catch(() => null))?.equals(sourceBytes) ===
          true,
      `fileName=${first?.fileName}`
    )
    record(
      'EXIF 方向摆正：编码 400×300 / 方向 6 → 显示 300×400',
      first?.encodedWidth === 400 && first?.encodedHeight === 300 && first?.orientation === 6 && first?.displayWidth === 300 && first?.displayHeight === 400,
      `${first?.encodedWidth}×${first?.encodedHeight} o${first?.orientation} → ${first?.displayWidth}×${first?.displayHeight}`
    )
    record(
      '缩略图全部生成，暂存区不留半成品',
      (await exists(path.join(projectRoot, 'thumbnails', `${first?.id}.jpg`))) &&
        (await exists(path.join(projectRoot, 'thumbnails', `${second?.id}.jpg`))) &&
        (await readdir(path.join(projectRoot, '.tmp'))).length === 0
    )

    const asked = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: [flatFile],
      duplicatePolicy: 'ask',
      existingHashes: [second?.hash ?? '']
    })
    record(
      '重复哈希在写盘前被问住（photos/ 数量不变）',
      asked.kind === 'duplicates' &&
        asked.duplicates.length === 1 &&
        asked.duplicates[0].duplicateOf.kind === 'existing' &&
        (await readdir(path.join(projectRoot, 'photos'))).length === 2,
      asked.kind ?? asked.failure ?? ''
    )

    const heicHeader = Buffer.alloc(16)
    heicHeader.writeUInt32BE(24, 0)
    heicHeader.write('ftyp', 4, 'latin1')
    heicHeader.write('heic', 8, 'latin1')
    const fakeHeic = path.join(cameraCard, '实况主图.heic')
    await writeFile(fakeHeic, Buffer.concat([heicHeader, Buffer.alloc(64, 7)]))
    const heicResult = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: [fakeHeic],
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    record(
      'HEIC 已开放：解码失败只隔离这一张，照片与缓存零残留（FR-PHOTO-01）',
      heicResult.kind === 'imported' &&
        heicResult.photos.length === 0 &&
        heicResult.failures.length === 1 &&
        String(heicResult.failures[0].reason).includes('HEIC 解码失败') &&
        (await readdir(path.join(projectRoot, 'photos'))).length === 2 &&
        (await readdir(path.join(projectRoot, '.tmp'))).length === 0,
      heicResult.failures?.[0]?.reason ?? heicResult.failure ?? ''
    )

    const saved = await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos }
    })
    const onDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record('导入结果可写入文档契约并原子落盘', saved.kind === 'saved' && onDisk.photos.length === 2, saved.kind ?? saved.failure ?? '')

    // 拖放走的是界面这一侧的通路（dataTransfer.files → webUtils.getPathForFile → 导入），
    // 落在照片列表上而不是导入条上：旧实现只在那一小块里认拖放，拖到列表上什么都不会发生
    const droppedFile = path.join(cameraCard, '拖入 样本.jpg')
    await SHARP({ create: { width: 200, height: 150, channels: 3, background: '#779966' } })
      .jpeg({ quality: 80 })
      .toFile(droppedFile)
    const beforeDrop = (await domOrder(editorSession)).length
    await dragFileOnto(editorSession, droppedFile, '[data-smoke="photo-list"]')
    const afterDrop = await waitFor(
      '拖放后列表出现新照片',
      async () => {
        const count = (await domOrder(editorSession)).length
        return count > beforeDrop ? count : null
      },
      20000
    ).catch(() => beforeDrop)
    record(
      '文件拖到窗口任意位置都能导入（FR-PHOTO-01）',
      afterDrop === beforeDrop + 1,
      `${beforeDrop} → ${afterDrop} 张`
    )
    await waitForSaved(editorSession)

    // 进度事件可能晚于请求完成到达；结束后必须忽略，否则"正在补齐…"会永远停在中途
    const derivedSettled = await waitFor(
      '派生图补齐状态收口',
      async () => {
        const busy = await editorSession.evaluate(
          `(() => { const text = document.body.innerText; return [text.includes('正在补齐缩略图'), text.includes('正在准备预览图')] })()`
        )
        return busy[0] || busy[1] ? null : true
      },
      20000
    ).catch(() => false)
    record('派生图补齐完成后进度文案消失（迟到进度不覆盖完成态）', derivedSettled === true)

    // FR-PHOTO-04：详情面板改名 —— 文档、列表与 photos/ 三处同时改名，Ctrl+Z 后磁盘也改回来
    await editorSession.evaluate(
      `document.querySelector('[data-photo-index="0"]').querySelector('[data-smoke="photo-pick"]').click()`
    )
    await sleep(300)
    const photoDir = path.join(projectRoot, 'photos')
    // 界面里的文档只认自己拖进来的那张：原名从刚写下的 project.json 取，不从目录列表猜
    const beforeRename = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const originalName = beforeRename.photos[0]?.fileName ?? '×'
    await editorSession.evaluate(
      `(() => { const input = document.querySelector('[data-smoke="photo-name-input"]'); input.focus(); input.select(); })()`
    )
    await editorSession.send('Input.insertText', { text: '海边日落' })
    await sleep(200)
    await editorSession.evaluate(`document.querySelector('[data-smoke="photo-name-input"]').blur()`)
    await waitForSaved(editorSession)
    const renamed = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '详情面板改名：文档与 photos/ 里的文件同时改掉（FR-PHOTO-04）',
      renamed.photos[0]?.fileName === '海边日落.jpg' &&
        (await exists(path.join(photoDir, '海边日落.jpg'))) &&
        (await exists(path.join(photoDir, originalName))) === false,
      `${originalName} → ${renamed.photos[0]?.fileName ?? '×'}`
    )

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    await waitForSaved(editorSession)
    const undone = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '撤销改名：文档与磁盘同时回到原名（撤销只换文档，文件跟着走）',
      undone.photos[0]?.fileName === originalName &&
        (await exists(path.join(photoDir, originalName))) &&
        (await exists(path.join(photoDir, '海边日落.jpg'))) === false,
      `${renamed.photos[0]?.fileName ?? '×'} → ${undone.photos[0]?.fileName ?? '×'}`
    )

    const served = await editorSession.evaluate(
      `(async () => { const img = new Image(); img.src = 'pzfile://project/thumbnails/${first?.id}.jpg'; await img.decode(); return img.naturalWidth })()`
    )
    record('缩略图经 pzfile 授权根可取到', served > 0, `宽 ${served}px`)

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    record('关闭项目后释放项目锁', (await exists(path.join(projectRoot, 'project.json.lock'))) === false)
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/**
 * 把磁盘文件拖进窗口：CDP 的拖拽事件带真实文件路径，命中判定也在窗口真实坐标上发生，
 * 与资源管理器拖放走同一条 `dataTransfer.files` → `webUtils.getPathForFile` 通路。
 */
async function dragFileOnto(editorSession, file, selector) {
  const at = await editorSession.evaluate(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`
  )
  const data = { items: [], files: [file], dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await editorSession.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data })
    await sleep(150)
  }
}

/** 排序控件收在一个折叠菜单里：先点开再选项，与用户操作同一条路径 */
async function openSortMenu(editorSession) {
  await editorSession.evaluate(`document.querySelector('[data-smoke="sort-trigger"]').click()`)
  await waitFor(
    '排序菜单展开',
    async () =>
      (await editorSession.evaluate(
        `document.querySelector('[data-smoke="sort-menu"]')?.matches(':popover-open') === true`
      ))
        ? true
        : null,
    5000
  )
}

/** 列表当前的顺序：从上到下读行的 `data-photo-name`，只看虚拟滚动渲染出来的那几行 */
async function domOrder(editorSession) {
  return editorSession.evaluate(
    `[...document.querySelectorAll('[data-photo-index]')].sort((a, b) => a.dataset.photoIndex - b.dataset.photoIndex).map((el) => el.dataset.photoName)`
  )
}

/** 等列表把顺序画出来并且落盘完成：顺序验收必须同时满足"界面看得见"和"磁盘存得住" */
async function waitForOrder(editorSession, expected) {
  const deadline = Date.now() + 12000
  let seen = []
  for (;;) {
    seen = await domOrder(editorSession)
    if (seen.join('\n') === expected.join('\n')) return true
    if (Date.now() > deadline) {
      // 顺序断言最容易"超时但看不出差在哪"，把实际顺序带进错误信息
      throw new Error(`等待超时：列表顺序没变成 ${expected.join(' → ')}（实际 ${seen.join(' → ')}）`)
    }
    await sleep(200)
  }
}

async function waitForSaved(editorSession) {
  return waitFor(
    '改动写入项目文件',
    async () => {
      const text = await editorSession.evaluate(
        `document.querySelector('[data-smoke="save-state"]')?.textContent ?? ''`
      )
      return text.includes('已保存') ? text : null
    },
    12000
  )
}

/** 确认对话框：用真实鼠标点击「确认」，与用户操作同一条 `form method="dialog" → onClose → onConfirm` 回调 */
async function confirmOpenDialog(editorSession) {
  // showModal 的焦点与关闭回调需要先落定，过早点击会丢一次
  await sleep(200)
  const at = await editorSession.evaluate(`(() => {
    const button = document.querySelector('dialog[open] [data-smoke="confirm-ok"]')
    if (button === null) throw new Error('确认框没有打开')
    const rect = button.getBoundingClientRect()
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
  })()`)
  await editorSession.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: at.x,
    y: at.y,
    button: 'left',
    clickCount: 1
  })
  await editorSession.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: at.x,
    y: at.y,
    button: 'left',
    clickCount: 1
  })
  await sleep(300)
}

/**
 * 指针拖拽排序：用合成 `PointerEvent` 复现"按住手柄拖到另一行"。
 * dnd-kit 只认 `pointerdown` 落在手柄内、后续事件在文档上，因此合成事件与真实鼠标同路径。
 */
async function dragRow(editorSession, fromIndex, toIndex) {
  return editorSession.evaluate(
    `(async () => {
      const rows = () => [...document.querySelectorAll('[data-photo-index]')].sort((a, b) => a.dataset.photoIndex - b.dataset.photoIndex)
      const handle = rows()[${fromIndex}].querySelector('[data-smoke="photo-handle"]')
      const target = rows()[${toIndex}].getBoundingClientRect()
      const start = handle.getBoundingClientRect()
      const origin = { x: start.x + start.width / 2, y: start.y + start.height / 2 }
      const destination = { x: target.x + 30, y: target.y + target.height / 2 }
      const fire = (node, type, at) =>
        node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: at.x, clientY: at.y }))
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      fire(handle, 'pointerdown', origin)
      await wait(60)
      for (let step = 1; step <= 8; step += 1) {
        const ratio = step / 8
        fire(document, 'pointermove', { x: origin.x + (destination.x - origin.x) * ratio, y: origin.y + (destination.y - origin.y) * ratio })
        await wait(40)
      }
      const ghost = document.querySelector('[data-smoke="photo-ghost"]') !== null
      fire(document, 'pointerup', destination)
      await wait(120)
      return ghost
    })()`
  )
}

/**
 * T4 的真实环境验收（需求文档 FR-ORDER-01/02，总体设计稿 §10）：
 * 界面里的自动排序、键盘移动、指针拖拽都作用在真实照片与真实磁盘上，
 * 关闭再重开后顺序必须还是那一份 —— 顺序真值只有 `photos` 数组下标（D-09）。
 */
async function runOrderChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-order-'))
  try {
    const projectRoot = path.join(workspace, '排序项目')
    const cameraCard = path.join(workspace, '相机卡')
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '排序项目' }), null, 2),
      'utf8'
    )

    const SAMPLES = [
      { file: '海边 日落.jpg', kind: 'jpeg', takenAt: '2026-05-03T06:00:00.000Z' },
      { file: '山雾 清晨.png', kind: 'png', takenAt: null },
      { file: '第2天的快照.webp', kind: 'webp', takenAt: '2026-05-01T06:00:00.000Z' }
    ]
    const sources = []
    for (const [index, sample] of SAMPLES.entries()) {
      const file = path.join(cameraCard, sample.file)
      const builder = SHARP({
        create: { width: 320 + index * 40, height: 240 + index * 30, channels: 3, background: ['#8aa6c8', '#9fc08a', '#c8a68a'][index] }
      })
      await (sample.kind === 'jpeg' ? builder.jpeg({ quality: 80 }) : sample.kind === 'png' ? builder.png() : builder.webp({ quality: 80 })).toFile(file)
      sources.push(file)
    }

    const opened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const imported = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: sources,
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    const photos = (imported.photos ?? []).map((photo, index) => ({ ...photo, takenAt: SAMPLES[index]?.takenAt ?? null }))
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    const reloaded = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const importedNames = photos.map((photo) => photo.fileName)

    const listReady = await waitFor(
      '照片列表渲染出导入的三张照片',
      async () => {
        const snapshot = await editorSession.evaluate(
          `(() => { const rows = [...document.querySelectorAll('[data-photo-index]')]; const thumbs = [...rows].filter((row) => { const img = row.querySelector('img'); return img !== null && img.complete && img.naturalWidth > 0 }); return { rows: rows.length, thumbs: thumbs.length, count: document.querySelector('[data-smoke="photo-count"]')?.textContent ?? '', selected: document.querySelector('[data-smoke="photo-pick"]')?.getAttribute('aria-pressed') } })()`
        )
        return snapshot.rows === 3 && snapshot.thumbs === 3 && snapshot.count.startsWith('3') ? snapshot : null
      },
      15000
    )
    record(
      '打开项目后界面镜像到主进程的会话，列表用缩略图档渲染真实照片',
      listReady !== null,
      `${listReady?.rows} 行 / ${listReady?.thumbs} 张缩略图 / ${listReady?.count}`
    )
    record(
      '列表顺序就是磁盘顺序，序号由下标派生',
      (await domOrder(editorSession)).join('\n') === importedNames.join('\n'),
      (await domOrder(editorSession)).join(' → ')
    )

    const firstRowStyle = await editorSession.evaluate(
      `(() => { const row = document.querySelector('[data-photo-index="0"]'); const box = row.getBoundingClientRect(); return { height: Math.round(box.height), top: Math.round(box.top) } })()`
    )
    record('行高固定且按数组下标排布（虚拟滚动的前提）', firstRowStyle.height > 40, `${firstRowStyle.height}px @ ${firstRowStyle.top}px`)

    const sortBar = await editorSession.evaluate(
      `(() => { const bar = document.querySelector('[data-smoke="photo-sort-bar"]'); const outside = [...bar.querySelectorAll('button')].filter((button) => button.closest('[data-smoke="sort-menu"]') === null); return { buttons: outside.length, label: bar.querySelector('[data-smoke="sort-trigger"]')?.textContent ?? '' } })()`
    )
    record(
      '排序收成一个按钮，按钮上直接显示当前排序（点击才展开）',
      sortBar.buttons === 1 && sortBar.label.includes('拍摄时间') && sortBar.label.includes('↑'),
      `${sortBar.buttons} 个控件 · ${sortBar.label}`
    )

    await openSortMenu(editorSession)
    const menuBox = await editorSession.evaluate(
      `(() => { const t = document.querySelector('[data-smoke="sort-trigger"]').getBoundingClientRect(); const p = document.querySelector('[data-smoke="sort-menu"]').getBoundingClientRect(); return { triggerBottom: Math.round(t.bottom), triggerLeft: Math.round(t.left), panelTop: Math.round(p.top), panelLeft: Math.round(p.left), panelWidth: Math.round(p.width) } })()`
    )
    record(
      '展开层贴在按钮下方（锚点定位生效，不是居中飘在屏幕上）',
      Math.abs(menuBox.panelTop - menuBox.triggerBottom) <= 12 &&
        Math.abs(menuBox.panelLeft - menuBox.triggerLeft) <= 12 &&
        menuBox.panelWidth >= 148,
      JSON.stringify(menuBox)
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="sort-trigger"]').click()`)

    const sortedAsc = [importedNames[2], importedNames[0], importedNames[1]]
    await openSortMenu(editorSession)
    await editorSession.evaluate(`document.querySelector('[data-smoke="sort-apply"]').click()`)
    const dialogText = await waitFor(
      '覆盖手动顺序前弹出确认门槛',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('dialog[open]')?.innerText ?? null`)
        return text === null ? null : text
      },
      8000
    )
    record(
      '自动排序先确认"会覆盖手动顺序"，并说清无时间照片的去向与可撤销',
      dialogText.includes('覆盖') && dialogText.includes('读不出拍摄时间') && dialogText.includes('Ctrl+Z'),
      dialogText.replace(/\s+/g, ' ').slice(0, 120)
    )

    await confirmOpenDialog(editorSession)
    await waitForOrder(editorSession, sortedAsc)
    await waitForSaved(editorSession)
    const afterSort = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '按拍摄时间升序重排后，读不出时刻的排到最后，磁盘与界面一致',
      (afterSort.photos ?? []).map((photo) => photo.fileName).join('\n') === sortedAsc.join('\n'),
      sortedAsc.join(' → ')
    )

    await openSortMenu(editorSession)
    await editorSession.evaluate(`document.querySelector('[data-smoke="sort-apply"]').click()`)
    const alreadySortedNotice = await waitFor(
      '顺序已符合时给出"已经是该顺序"的提示',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('[data-smoke="sort-notice"]')?.textContent ?? ''`)
        return text.includes('已经是') ? text : null
      },
      8000
    )
    const askedAgain = await editorSession.evaluate(`document.querySelector('dialog[open]') !== null`)
    record('顺序已符合时不再要求确认', askedAgain === false && (await domOrder(editorSession)).join('\n') === sortedAsc.join('\n'), alreadySortedNotice)

    await editorSession.evaluate(
      `(() => { const first = document.querySelector('[data-photo-index="0"]'); first.querySelector('[data-smoke="photo-pick"]').click(); return first.dataset.photoName })()`
    )
    const movedDown = [sortedAsc[1], sortedAsc[0], sortedAsc[2]]
    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }))`
    )
    await waitForOrder(editorSession, movedDown)
    await waitForSaved(editorSession)
    const selectedAfterMove = await editorSession.evaluate(
      `(() => { const rows = [...document.querySelectorAll('[data-photo-index]')]; const picked = rows.find((row) => row.querySelector('[data-smoke="photo-pick"]')?.getAttribute('aria-pressed') === 'true'); return picked ? [Number(picked.dataset.photoIndex), picked.dataset.photoName] : null })()`
    )
    record(
      'Alt+↓ 把选中的照片下移一位，序号与选中项一起跟随',
      movedDown.join('\n') === (await domOrder(editorSession)).join('\n') &&
        selectedAfterMove?.[0] === 1 &&
        selectedAfterMove?.[1] === movedDown[1],
      JSON.stringify(selectedAfterMove)
    )

    const dragged = [movedDown[1], movedDown[2], movedDown[0]]
    const ghostShown = await dragRow(editorSession, 0, 2)
    let dragSettled = true
    try {
      await waitForOrder(editorSession, dragged)
      await waitForSaved(editorSession)
    } catch {
      dragSettled = false
    }
    const orderAfterDrag = await domOrder(editorSession)
    record(
      '按住手柄拖到另一行即可改顺序，序号随下标重算',
      dragSettled && orderAfterDrag.join('\n') === dragged.join('\n'),
      orderAfterDrag.join(' → ')
    )
    record('拖拽期间显示跟随指针的幽灵行', ghostShown === true)

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    const reopened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const onDisk = reopened.project.document.photos.map((photo) => photo.fileName)
    const afterReopen = await waitFor(
      '重新打开后列表按磁盘顺序渲染',
      async () => (((await domOrder(editorSession)).join('\n') === onDisk.join('\n')) ? onDisk : null),
      12000
    )
    record(
      '关闭再重开，排序改动原样还在（T4 出口标准）',
      afterReopen !== null && onDisk.join('\n') === dragged.join('\n'),
      onDisk.join(' → ')
    )

    const crowded = reopened.project.document.photos.flatMap((photo, index) =>
      Array.from({ length: 100 }, (_, slot) => ({
        ...photo,
        id: randomUUID(),
        hash: sha256(Buffer.from(`padding-${index}-${slot}`))
      }))
    )
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...reopened.project.document, photos: crowded }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const bigList = await waitFor(
      '300 张的列表渲染完成',
      async () => {
        const snapshot = await editorSession.evaluate(
          `(() => { const rows = [...document.querySelectorAll('[data-photo-index]')]; return { rows: rows.length, listed: document.querySelector('[data-smoke="photo-count"]')?.textContent ?? '' } })()`
        )
        return snapshot.listed.startsWith('300') ? snapshot : null
      },
      12000
    )
    record(
      '300 张只渲染窗口内的行，DOM 行数远低于总数（AGENTS.md §4.9）',
      bigList.rows > 0 && bigList.rows < 60,
      `${bigList.rows} 行 / ${bigList.listed}`
    )

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/**
 * 自由版面的真实环境验收（FR-LAYOUT-01…05、FR-DESC-01、FR-EDIT-01）：
 * 人工加页、从素材区拖照片进页面、移动、等比缩放、就地写描述、切方向与边距，
 * 每一步都经真实界面事件进入唯一写入口，并落到真实 `project.json`。
 *
 * 打印入口没有界面入口了（开发检查已移除），但仍经同一 IPC 打开，验证"预览与打印同一份版面"。
 */
async function runFreeLayoutChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-free-'))
  const projectRoot = path.join(workspace, '自由版面')
  const cameraCard = path.join(workspace, '相机卡')
  let printSession = null
  try {
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '自由版面', subtitle: '手工排版' }), null, 2),
      'utf8'
    )

    const sources = []
    for (const [index, shape] of SAMPLE_SHAPES.slice(0, 6).entries()) {
      const file = path.join(cameraCard, shape.file)
      sources.push(file)
      await SHARP({
        create: { width: shape.width, height: shape.height, channels: 3, background: `hsl(${shape.hue} 45% ${32 + index * 4}%)` }
      })
        .jpeg({ quality: 72 })
        .toFile(file)
    }

    const opened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const imported = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: sources,
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos: imported.photos }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })

    // 夹具按新模型直接写 `pages.elements`：读的仍是迁移 + 契约 + 不变式通路
    const disk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    disk.photos = disk.photos.map((photo, index) => ({ ...photo, description: sampleDescription(index) }))
    disk.pages = fixturePages(disk.photos)
    await writeFile(path.join(projectRoot, 'project.json'), JSON.stringify(disk, null, 2), 'utf8')

    const reopened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const document = reopened.project.document
    const pageCount = document.pages.length
    record('自由版面夹具通过契约与不变式校验', reopened.kind === 'opened' && pageCount === 6, `打开 ${reopened.kind}，${pageCount} 页`)

    await waitFor(
      '预览渲染 6 页并补齐预览档',
      async () => {
        const value = await editorSession.evaluate(`(() => {
          const page = document.querySelector('[data-smoke="preview-page"] .pz-page')
          const images = [...(page?.querySelectorAll('img') ?? [])]
          return {
            counter: document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? '',
            loaded: images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0)
          }
        })()`)
        return value.loaded && value.counter.includes('/ 6') ? value : null
      },
      30000
    )

    // 打印入口：同一份文档、同一档派生图，编辑器里没有按钮，直接走 IPC 开窗
    await callInEditor(editorSession, 'print-window:open', { document, tier: 'preview' })
    const target = await waitFor('打印窗口出现', async () => await printTarget(), 15000)
    printSession = await connect(target.webSocketDebuggerUrl)
    const printState = await waitFor('打印窗口版面与图片就绪', async () => {
      const value = await printSession.evaluate(`document && document.body ? ({
        pages: document.querySelectorAll('.pz-page').length,
        overlays: document.querySelectorAll('.pz-editor-only').length,
        pageWidth: getComputedStyle(document.querySelector('.pz-page')).getPropertyValue('--pz-page-w').trim(),
        slotWidths: [...new Set([...document.querySelectorAll('.pz-slot')].map((el) => el.style.width))],
        textFont: getComputedStyle(document.querySelector('.pz-text')).fontFamily,
        serif400: document.fonts.check('4.6mm "PZ Serif"'),
        imagesLoaded: [...document.images].length > 0 && [...document.images].every((img) => img.complete && img.naturalWidth > 0),
        imageRoots: [...new Set([...document.images].map((img) => new URL(img.src).hostname))],
        strongCount: document.querySelectorAll('.pz-text strong').length,
        emCount: document.querySelectorAll('.pz-text em').length,
        folioCount: [...document.querySelectorAll('.pz-text')].filter((el) => /^\\d+$/.test(el.textContent.trim())).length
      }) : null`)
      return value && value.pages === pageCount && value.imagesLoaded ? value : null
    })
    record('打印入口按文档渲染全部页面', printState.pages === pageCount, `实际 ${printState.pages} 页`)
    record('打印入口不渲染编辑器叠加层', printState.overlays === 0, `叠加层 ${printState.overlays} 个`)
    record('页宽按 mm 生效（A4 纵向 210mm）', printState.pageWidth === '210mm', printState.pageWidth)
    const expectedWidths = [
      ...new Set(
        document.pages.flatMap((page) =>
          page.elements.filter((element) => element.kind === 'photo').map((element) => `${element.rect.w}mm`)
        )
      )
    ]
    record(
      '照片宽度按文档的 mm 生效',
      expectedWidths.length > 0 && expectedWidths.every((width) => printState.slotWidths.includes(width)),
      `文档 ${expectedWidths.join(', ')} · 渲染 ${printState.slotWidths.join(', ')}`
    )
    record(
      '版面字体是内置的 PZ Serif',
      printState.textFont.includes('PZ Serif') && printState.serif400 === true,
      printState.textFont
    )
    record(
      '经 pzfile 项目根取派生图',
      printState.imageRoots.length === 1 && printState.imageRoots[0] === 'project',
      printState.imageRoots.join(',')
    )
    record('富文本粗体与斜体进到版面 DOM', printState.strongCount > 0 && printState.emCount > 0, `strong ${printState.strongCount}，em ${printState.emCount}`)
    record('页码画在每一页', printState.folioCount === pageCount, `页码 ${printState.folioCount} 处 / ${pageCount} 页`)
    await callInEditor(editorSession, 'print-window:close')
    await waitFor('打印窗口关闭', async () => ((await printTarget()) === undefined ? true : null), 10000)
    printSession.close()
    printSession = null

    // 新增页面：空白页 + 提示；页数立刻反映在底栏
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-add-page"]').click()`)
    await waitFor(
      '新增第 7 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes('/ 7')
          ? true
          : null),
      8000
    )
    record('手工新增空白页', true, '6 → 7 页')

    // 从素材区把第一张照片拖进当前页（原生 HTML5 拖拽，与用户操作同一条事件路径）
    const firstPhoto = document.photos[0]
    await editorSession.evaluate(`(() => {
      const stage = document.querySelector('[data-smoke="preview-stage"]')
      const area = stage.querySelector('[data-pz-display-area]').getBoundingClientRect()
      const transfer = new DataTransfer()
      transfer.setData('application/x-photozine-photo', ${JSON.stringify(firstPhoto.id)})
      const options = { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: area.left + area.width / 2, clientY: area.top + area.height / 3 }
      document.querySelector('[data-smoke="preview-canvas"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: area.left + 4, clientY: area.top + 4 }))
      stage.dispatchEvent(new DragEvent('dragover', options))
      stage.dispatchEvent(new DragEvent('drop', options))
    })()`)
    await waitForSaved(editorSession)
    const afterDrop = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const dropped = afterDrop.pages.at(-1)
    record(
      '拖入照片同时生成照片元素与描述元素',
      dropped.elements.filter((element) => element.kind === 'photo').length === 1 &&
        dropped.elements.filter((element) => element.kind === 'description').length === 1,
      `${dropped.elements.length} 个元素`
    )
    record(
      '照片元素落在显示区内且宽高比等于照片比例',
      (() => {
        const element = dropped.elements.find((item) => item.kind === 'photo')
        const photo = disk.photos.find((item) => item.id === element.photoId)
        return element.rect.x >= 0 && element.rect.y >= 0 && Math.abs(element.rect.h - element.rect.w / photo.aspect) < 0.2
      })(),
      JSON.stringify(dropped.elements.find((item) => item.kind === 'photo')?.rect)
    )

    // 页面缩略图栏：按页渲染、当前页高亮、点击跳页；拖动缩略图调整页序（一次操作可撤销）
    const railInfo = await editorSession.evaluate(`(() => {
      const rail = document.querySelector('[data-smoke="page-rail"]')
      if (rail === null) return null
      const thumbs = [...rail.querySelectorAll('[data-smoke="page-thumb"]')]
      const active = rail.querySelector('[aria-current="page"]')
      return {
        count: thumbs.length,
        activeIndex: active === null ? -1 : Number(active.getAttribute('data-page-index')),
        image: rail.querySelector('img')?.getAttribute('src') ?? ''
      }
    })()`)
    record(
      '页面缩略图按页渲染、高亮当前页并用缩略图档取图',
      railInfo !== null && railInfo.count === 7 && railInfo.activeIndex === 6 && railInfo.image.includes('/thumbnails/'),
      JSON.stringify(railInfo)
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="page-rail"] [data-page-index="0"]').click()`)
    const jumped = await waitFor(
      '点击缩略图跳到第 1 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes('第 1')
          ? true
          : null),
      8000
    ).catch(() => false)
    record('点击缩略图跳页', jumped === true)
    await editorSession.evaluate(`document.querySelector('[data-smoke="page-rail"] [data-page-index="6"]').click()`)
    await waitFor(
      '回到第 7 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes('第 7')
          ? true
          : null),
      8000
    )

    const rulerInfo = await editorSession.evaluate(`(() => {
      const top = document.querySelector('[data-smoke="ruler-top"]')
      const left = document.querySelector('[data-smoke="ruler-left"]')
      const corner = document.querySelector('[data-smoke="ruler-corner"]')
      return {
        top: top !== null,
        left: left !== null,
        unit: corner?.textContent ?? '',
        labels: document.querySelectorAll('[data-smoke="ruler-label"]').length
      }
    })()`)
    record(
      '工作区上边与左边带毫米标尺',
      rulerInfo.top === true && rulerInfo.left === true && rulerInfo.unit === 'mm' && rulerInfo.labels >= 4,
      JSON.stringify(rulerInfo)
    )

    await editorSession.evaluate(`(() => {
      const stage = document.querySelector('[data-smoke="preview-stage"]')
      const rect = stage.getBoundingClientRect()
      stage.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      }))
    })()`)
    const rulerCursor = await waitFor(
      '标尺出现鼠标位置指示线',
      async () => ((await editorSession.evaluate(`document.querySelector('[data-smoke="ruler-cursor"]') !== null`)) ? true : null),
      4000
    ).catch(() => false)
    record('鼠标在画布上移动时标尺显示当前位置', rulerCursor === true)

    const beforeReorder = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const firstPageId = beforeReorder.pages[0].id
    const lastPageId = beforeReorder.pages.at(-1).id
    await editorSession.evaluate(`(async () => {
      const rail = document.querySelector('[data-smoke="page-rail"]')
      const items = [...rail.querySelectorAll('[data-smoke="page-thumb"]')]
      const from = items[0]
      const to = items[items.length - 1]
      const transfer = new DataTransfer()
      const box = to.getBoundingClientRect()
      const options = { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: box.left + box.width / 2, clientY: box.bottom - 4 }
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
      await new Promise((resolve) => setTimeout(resolve, 80))
      to.dispatchEvent(new DragEvent('dragover', options))
      to.dispatchEvent(new DragEvent('drop', options))
      from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    })()`)
    await waitForSaved(editorSession)
    const reordered = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '拖拽缩略图把第 1 页移到最后',
      reordered.pages.at(-1)?.id === firstPageId && reordered.pages.length === beforeReorder.pages.length,
      `末页 ${reordered.pages.at(-1)?.id?.slice(0, 8)}`
    )
    const followed = await waitFor(
      '视图跟随被拖的页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes('第 7')
          ? true
          : null),
      8000
    ).catch(() => false)
    record('调整页序后视图跟随被拖的页', followed === true)

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    await waitForSaved(editorSession)
    const restored = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '撤销后页序恢复（拖拽排序走命令队列）',
      restored.pages[0]?.id === firstPageId && restored.pages.at(-1)?.id === lastPageId
    )

    // 页面内就地编辑描述
    await editorSession.evaluate(`(() => {
      const box = document.querySelector('[data-smoke="preview-element"][data-element-kind="description"]')
      box.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })()`)
    await waitFor(
      '就地编辑框出现',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="page-text-editor"]') !== null`))
          ? true
          : null,
      8000
    )
    await editorSession.evaluate(`(() => {
      const editor = document.querySelector('[data-smoke="page-text-editor"]')
      editor.focus()
      document.execCommand('insertText', false, '冒烟就地描述')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await waitForSaved(editorSession)
    const afterText = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const editedPhotoId = afterText.pages.at(-1).elements.find((element) => element.kind === 'description').photoId
    const descriptionText = JSON.stringify(afterText.photos.find((photo) => photo.id === editedPhotoId).description)
    record('描述在页面上就地编辑并落盘', descriptionText.includes('冒烟就地描述'), descriptionText.slice(0, 80))

    // 点空白处收起编辑，再把照片拖到左上方
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-canvas"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 4, clientY: 4 }))`)
    // 选中框的高度来自镜像文字：镜像必须和版面文字吃同一套段距，否则框会比文字高出一截
    const mirrorState = await editorSession.evaluate(`(() => {
      const box = document.querySelector('[data-smoke="preview-element"][data-element-kind="description"]')
      const paragraph = box?.querySelector('p')
      if (box === null || paragraph === null || paragraph === undefined) return null
      const style = getComputedStyle(paragraph)
      return {
        marginTop: style.marginTop,
        marginBottom: style.marginBottom,
        lineHeight: parseFloat(style.lineHeight),
        boxHeight: box.getBoundingClientRect().height
      }
    })()`)
    record(
      '描述选中框与文字同高（镜像段落不带浏览器默认外边距）',
      mirrorState !== null &&
        mirrorState.marginTop === '0px' &&
        mirrorState.marginBottom === '0px' &&
        mirrorState.boxHeight <= mirrorState.lineHeight * 1.6,
      JSON.stringify(mirrorState)
    )
    // 描述框吸附：先拖离照片中心，再拖到中心附近 0.8mm，松手后应与照片中心对齐
    const dragDescription = async (byMm) => {
      const guide = await editorSession.evaluate(`(async () => {
        const area = document.querySelector('[data-smoke="preview-stage"] [data-pz-display-area]')
        const pxPerMm = area.getBoundingClientRect().width / parseFloat(area.style.width)
        const desc = area.querySelector('[data-smoke="preview-element"][data-element-kind="description"]')
        const photo = area.querySelector('[data-smoke="preview-element"][data-element-kind="photo"]')
        const start = desc.getBoundingClientRect()
        const target = photo.getBoundingClientRect()
        const origin = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
        const dx = ${byMm} === null
          ? target.left + target.width / 2 - origin.x + 0.8 * pxPerMm
          : ${byMm} * pxPerMm
        const fire = (node, type, x, y) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y }))
        fire(desc, 'pointerdown', origin.x, origin.y)
        await new Promise((resolve) => setTimeout(resolve, 30))
        fire(window, 'pointermove', origin.x + dx, origin.y)
        await new Promise((resolve) => setTimeout(resolve, 60))
        const line = document.querySelector('[data-smoke="snap-guide"]')
        const observed = line === null ? null : {
          left: parseFloat(line.style.left),
          height: line.getBoundingClientRect().height,
          color: getComputedStyle(line).borderLeftColor
        }
        fire(window, 'pointerup', origin.x + dx, origin.y)
        await new Promise((resolve) => setTimeout(resolve, 60))
        return observed
      })()`)
      await waitForSaved(editorSession)
      const saved = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
      return { rect: saved.pages.at(-1).elements.find((element) => element.kind === 'description').rect, guide }
    }
    await dragDescription(12)
    const snapMove = await dragDescription(null)
    const snappedDoc = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const snappedPhoto = snappedDoc.pages.at(-1).elements.find((element) => element.kind === 'photo').rect
    const photoCenter = snappedPhoto.x + snappedPhoto.w / 2
    record(
      '描述中心拖到照片中心附近时自动吸附成轴对称',
      Math.abs(snapMove.rect.x + snapMove.rect.w / 2 - photoCenter) <= 0.05,
      `描述中心 ${(snapMove.rect.x + snapMove.rect.w / 2).toFixed(1)} / 照片中心 ${photoCenter.toFixed(1)}`
    )
    record(
      '吸附命中时显示淡蓝色中轴线',
      snapMove.guide !== null && Math.abs(snapMove.guide.left - photoCenter) <= 0.2 && snapMove.guide.height > 0,
      JSON.stringify(snapMove.guide)
    )

    const photoRectBefore = afterText.pages.at(-1).elements.find((element) => element.kind === 'photo').rect
    await editorSession.evaluate(`(async () => {
      const box = document.querySelector('[data-smoke="preview-element"][data-element-kind="photo"]')
      const start = box.getBoundingClientRect()
      const fire = (node, type, x, y) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y }))
      fire(box, 'pointerdown', start.left + start.width / 2, start.top + start.height / 2)
      await new Promise((resolve) => setTimeout(resolve, 30))
      fire(window, 'pointermove', start.left + start.width / 2 + 40, start.top + start.height / 2 + 30)
      fire(window, 'pointerup', start.left + start.width / 2 + 40, start.top + start.height / 2 + 30)
    })()`)
    await waitForSaved(editorSession)
    const afterMove = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const photoRectAfter = afterMove.pages.at(-1).elements.find((element) => element.kind === 'photo').rect
    record(
      '拖动照片改变位置、尺寸不变',
      photoRectAfter.x !== photoRectBefore.x && photoRectAfter.w === photoRectBefore.w,
      `${JSON.stringify(photoRectBefore)} → ${JSON.stringify(photoRectAfter)}`
    )

    // 角手柄等比缩放
    const widthBefore = photoRectAfter.w
    await editorSession.evaluate(`(async () => {
      const handle = document.querySelector('[data-smoke="preview-handle-se"]')
      const start = handle.getBoundingClientRect()
      const fire = (node, type, x, y) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y }))
      fire(handle, 'pointerdown', start.left + start.width / 2, start.top + start.height / 2)
      await new Promise((resolve) => setTimeout(resolve, 30))
      fire(window, 'pointermove', start.left + start.width / 2 + 50, start.top + start.height / 2 + 30)
      fire(window, 'pointerup', start.left + start.width / 2 + 50, start.top + start.height / 2 + 30)
    })()`)
    await waitForSaved(editorSession)
    const afterResize = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const resized = afterResize.pages.at(-1).elements.find((element) => element.kind === 'photo')
    const resizedPhoto = afterResize.photos.find((photo) => photo.id === resized.photoId)
    record(
      '角手柄等比缩放，宽高比保持',
      resized.rect.w > widthBefore && Math.abs(resized.rect.h - resized.rect.w / resizedPhoto.aspect) < 0.2,
      `${widthBefore}mm → ${resized.rect.w}mm`
    )

    // 信息区：选素材照片只看照片详情；点工作区显示项目信息
    await editorSession.evaluate(`document.querySelector('[data-smoke="photo-pick"]').click()`)
    const photoSide = await waitFor(
      '信息区显示照片详情',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="side-photo"]') !== null && document.querySelector('[data-smoke="side-project"]') === null`))
          ? true
          : null,
      5000
    )
    record('选中素材照片时信息区只显示照片详情', photoSide === true)
    await editorSession.evaluate(`(() => {
      const editor = document.querySelector('[data-smoke="desc-editor"]')
      editor.focus()
      document.execCommand('insertText', false, '信息区写的描述')
    })()`)
    await waitForSaved(editorSession)
    const afterPanelDescription = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '信息区可为照片添加描述',
      JSON.stringify(afterPanelDescription.photos.find((photo) => photo.id === firstPhoto.id)?.description ?? {}).includes(
        '信息区写的描述'
      ),
      '照片详情里的描述已落盘'
    )

    // 删掉页面上的描述元素后，从信息区把描述补回（描述内容仍归照片）
    await editorSession.evaluate(`(() => {
      const box = document.querySelector('[data-smoke="preview-stage"] [data-smoke="preview-element"][data-element-kind="description"]')
      const rect = box.getBoundingClientRect()
      const options = { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, isPrimary: true, pointerType: 'mouse', clientX: rect.left + 6, clientY: rect.top + rect.height / 2 }
      box.dispatchEvent(new PointerEvent('pointerdown', options))
      window.dispatchEvent(new PointerEvent('pointerup', options))
    })()`)
    await sleep(200)
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-remove-element"]').click()`)
    await waitForSaved(editorSession)
    const afterRemove = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '删除描述元素后页面上不再有描述框',
      afterRemove.pages.at(-1).elements.every((element) => element.kind !== 'description')
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="photo-pick"]').click()`)
    const addEntry = await waitFor(
      '信息区出现补回描述入口',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="photo-add-description"]') !== null`)) ? true : null,
      5000
    ).catch(() => false)
    record('删除描述后信息区提供补回入口', addEntry === true)
    await editorSession.evaluate(`document.querySelector('[data-smoke="photo-add-description"]').click()`)
    await waitForSaved(editorSession)
    const afterRestore = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const restoredElement = afterRestore.pages.at(-1).elements.find((element) => element.kind === 'description')
    const restoredPhoto = afterRestore.photos.find((photo) => photo.id === restoredElement?.photoId)
    record(
      '补回描述后元素回到页面并沿用照片描述',
      restoredElement?.photoId === firstPhoto.id && JSON.stringify(restoredPhoto?.description ?? {}).includes('冒烟就地描述')
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-canvas"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 4, clientY: 4 }))`)
    const projectSide = await waitFor(
      '信息区回到项目信息',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="side-project"]') !== null && document.querySelector('[data-smoke="side-photo"]') === null`))
          ? true
          : null,
      5000
    )
    record('点击工作区时信息区显示项目信息', projectSide === true)
    record('界面不再显示开发检查', (await editorSession.evaluate(`document.body.innerText.includes('开发检查')`)) === false)

    // 页面设置：方向与四边距统一生效并落盘
    await editorSession.evaluate(`(() => {
      const select = document.querySelector('[data-smoke="project-orientation"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
      setter.call(select, 'landscape')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await waitForSaved(editorSession)
    const afterOrientation = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const landscapeWidth = await editorSession.evaluate(
      `(() => { const page = document.querySelector('[data-smoke="preview-page"] .pz-page'); return page === null ? '' : getComputedStyle(page).getPropertyValue('--pz-page-w').trim() })()`
    )
    record(
      '切 A4 横向后所有页面共用新方向',
      afterOrientation.layout.orientation === 'landscape' && landscapeWidth === '297mm',
      `${afterOrientation.layout.orientation} · ${landscapeWidth}`
    )

    await editorSession.evaluate(`(() => {
      const input = document.querySelector('[data-smoke="project-margin-top"]')
      input.focus()
      input.select()
    })()`)
    await editorSession.send('Input.insertText', { text: '20' })
    await sleep(300)
    await editorSession.evaluate(`document.querySelector('[data-smoke="project-margin-top"]').blur()`)
    await waitForSaved(editorSession)
    const afterMargin = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record('显示区边距经项目信息落盘', afterMargin.layout.marginsMm.top === 20, `上边距 ${afterMargin.layout.marginsMm.top}mm`)

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
  } finally {
    printSession?.close()
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/**
 * T12 的真实环境验收（需求文档 FR-EDIT-01/02/03、FR-PROJ-01，总体设计稿 §7/§10）：
 * 撤销/重做必须作用在真实文档与真实磁盘上，顶栏标签要跟着命令走，
 * 快捷键经真实键盘事件进入渲染进程；新建项目则要经主进程预检并在磁盘上留下可打开的空项目。
 */
async function runHistoryChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-history-'))
  const projectRoot = path.join(workspace, '撤销项目')
  const cameraCard = path.join(workspace, '相机卡')
  try {
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '撤销项目' }), null, 2),
      'utf8'
    )

    const sources = []
    for (const [index, name] of ['第一张.jpg', '第二张.jpg', '第三张.jpg'].entries()) {
      const file = path.join(cameraCard, name)
      sources.push(file)
      await SHARP({
        create: {
          width: 640 + index * 20,
          height: 480 + index * 20,
          channels: 3,
          background: `hsl(${200 + index * 40} 40% 55%)`
        }
      })
        .jpeg({ quality: 78 })
        .toFile(file)
    }

    const opened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const imported = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: sources,
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos: imported.photos }
    })
    // 导入走的是主进程 IPC，界面镜像要重新打开项目才会读到新的照片数组
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    await callInEditor(editorSession, 'project:open', { root: projectRoot })
    await waitFor(
      '列表渲染出三张照片',
      async () => {
        const count = await editorSession.evaluate(`document.querySelectorAll('[data-photo-index]').length`)
        return count === 3 ? count : null
      },
      15000
    )

    const original = await domOrder(editorSession)
    await editorSession.evaluate(
      `(() => { const first = document.querySelector('[data-photo-index="0"]'); first.querySelector('[data-smoke="photo-pick"]').click() })()`
    )
    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }))`
    )
    const moved = [original[1], original[0], original[2]]
    await waitForOrder(editorSession, moved)
    await waitForSaved(editorSession)
    const undoState = await editorSession.evaluate(`(() => {
      const button = document.querySelector('[data-smoke="undo"]')
      return {
        disabled: button?.disabled ?? true,
        label: button?.getAttribute('data-action-label') ?? '',
        save: document.querySelector('[data-smoke="save-state"]')?.textContent ?? ''
      }
    })()`)
    record(
      '改一次顺序后顶栏出现"撤销 移动「…」"，保存状态说明已落盘',
      undoState.disabled === false && undoState.label.includes('移动') && undoState.save.includes('已保存'),
      `${undoState.label} · ${undoState.save}`
    )

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    await waitForOrder(editorSession, original)
    await waitForSaved(editorSession)
    const redoState = await editorSession.evaluate(`(() => {
      const button = document.querySelector('[data-smoke="redo"]')
      return { disabled: button?.disabled ?? true, label: button?.getAttribute('data-action-label') ?? '' }
    })()`)
    record(
      'Ctrl+Z 撤销顺序改动并回到磁盘一致的状态，顶栏同时给出"重做 移动「…」"',
      redoState.disabled === false &&
        redoState.label.includes('移动') &&
        (await domOrder(editorSession)).join('\n') === original.join('\n'),
      redoState.label
    )

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    await waitForOrder(editorSession, moved)
    await waitForSaved(editorSession)
    record('Ctrl+Y 重做回到改动后的顺序', (await domOrder(editorSession)).join('\n') === moved.join('\n'))

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    const saved = await waitFor(
      'Ctrl+S 立即写盘',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="save-state"]')?.textContent ?? ''`)).includes(
          '已保存'
        )
          ? true
          : null),
      8000
    )
    record('Ctrl+S 立即保存，保存状态回到已保存', saved === true)

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    const dialogOpen = await waitFor(
      'Ctrl+N 打开新建项目对话框',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="new-project-dialog"]')?.open === true`))
          ? true
          : null,
      8000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="new-project-cancel"]').click()`)
    const dialogClosed = await waitFor(
      '取消后关闭新建项目对话框',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="new-project-dialog"]')?.open === false`))
          ? true
          : null,
      8000
    )
    record('Ctrl+N 打开新建项目对话框，取消后干净关闭', dialogOpen === true && dialogClosed === true)

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    const created = await callInEditor(editorSession, 'project:create', { parent: workspace, name: '冒烟新建' })
    const createdRoot = created.kind === 'created' ? created.root : null
    const createdOpened =
      createdRoot === null ? null : await callInEditor(editorSession, 'project:open', { root: createdRoot })
    record(
      '新建项目建出空项目并可直接打开（不覆盖同名文件夹）',
      created.kind === 'created' &&
        createdOpened?.kind === 'opened' &&
        (await stat(path.join(createdRoot, 'project.json'))).isFile() &&
        (await editorSession.evaluate(`document.querySelector('[data-smoke="project-name"]')?.textContent ?? ''`)) ===
          '冒烟新建',
      created.kind ?? created.failure ?? ''
    )
    if (createdRoot !== null) await callInEditor(editorSession, 'project:close', { root: createdRoot })
  } finally {
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/** PDF 每页内容流字节数：0 表示这一页什么都没画出来（空白页自检） */
function pdfPageContentSizes(pdf) {
  return pdf.getPages().map((page) => {
    const contents = pdf.context.lookup(page.node.get(PDFName.of('Contents')))
    const sizeOf = (object) => (object instanceof PDFStream ? object.getContents().length : 0)
    if (contents instanceof PDFArray) {
      return contents.asArray().reduce((total, item) => total + sizeOf(pdf.context.lookup(item)), 0)
    }
    return sizeOf(contents)
  })
}

/** 按页面坐标裁一块截图；先 `Page.enable`，调用方负责把页面放进视口 */
async function captureClip(session, rect) {
  const shot = await session.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      scale: 1
    }
  })
  return Buffer.from(shot.data, 'base64')
}

/** 允许 1px 内的取整错位：通道差超过 16 记为一个不同的像素，返回差异比例 */
function pixelDiffRatio(first, second, shiftX, shiftY) {
  const channels = first.info.channels
  const width = Math.min(first.info.width, second.info.width)
  const height = Math.min(first.info.height, second.info.height)
  let different = 0
  let total = 0
  for (let y = 0; y < height; y += 1) {
    const otherY = y + shiftY
    if (otherY < 0 || otherY >= second.info.height) continue
    for (let x = 0; x < width; x += 1) {
      const otherX = x + shiftX
      if (otherX < 0 || otherX >= second.info.width) continue
      const a = (y * first.info.width + x) * channels
      const b = (otherY * second.info.width + otherX) * second.info.channels
      total += 1
      for (let channel = 0; channel < 3; channel += 1) {
        if (Math.abs(first.data[a + channel] - second.data[b + channel]) > 16) {
          different += 1
          break
        }
      }
    }
  }
  return total === 0 ? 1 : different / total
}

/**
 * T11 的真实环境验收（需求文档 FR-EXPORT-01…05，总体设计稿 §6）：
 * 摘要与画质从文档派生并经命令入口落盘；真实导出走离屏窗口分批 `printToPDF`，
 * 断言只认磁盘上的 PDF 字节（页数、空白页、字体嵌入）、取消后的残留，
 * 以及"预览与打印是同一份版面"的像素差异（AGENTS.md §7.2/§7.4）。
 */
async function runExportChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-export-'))
  const projectRoot = path.join(workspace, '导出项目')
  const cameraCard = path.join(workspace, '相机卡')
  const exportDir = path.join(projectRoot, 'export')
  let printSession = null
  try {
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '导出项目', subtitle: '预览即导出' }), null, 2),
      'utf8'
    )

    const sources = []
    for (const [index, shape] of SAMPLE_SHAPES.entries()) {
      const file = path.join(cameraCard, shape.file)
      sources.push(file)
      await SHARP({
        create: { width: shape.width, height: shape.height, channels: 3, background: `hsl(${shape.hue} 45% ${38 + index * 2}%)` }
      })
        .jpeg({ quality: 74 })
        .toFile(file)
    }

    const opened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const imported = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: sources,
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos: imported.photos }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })

    const disk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    disk.photos = disk.photos.map((photo, index) => ({ ...photo, description: sampleDescription(index) }))
    disk.pages = fixturePages(disk.photos)
    await writeFile(path.join(projectRoot, 'project.json'), JSON.stringify(disk, null, 2), 'utf8')
    const reopened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const document = reopened.project.document
    const pageCount = document.pages.length

    await waitFor(
      '预览渲染全部页面并补齐预览档',
      async () => {
        const value = await editorSession.evaluate(`(() => {
          const page = document.querySelector('[data-smoke="preview-page"] .pz-page')
          const images = [...(page?.querySelectorAll('img') ?? [])]
          return {
            counter: document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? '',
            loaded: images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0)
          }
        })()`)
        return value.loaded && value.counter.includes(`/ ${pageCount}`) ? value : null
      },
      30000
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="export-open"]').click()`)
    const summary = await waitFor(
      '导出对话框给出摘要与默认路径',
      async () => {
        const value = await editorSession.evaluate(`(() => ({
          pages: document.querySelector('[data-smoke="export-pages"]')?.textContent ?? '',
          path: document.querySelector('[data-smoke="export-path"]')?.textContent ?? '',
          quality: document.querySelector('[data-smoke="export-quality"]')?.value ?? '',
          estimate: document.querySelector('[data-smoke="export-estimate"]')?.textContent ?? ''
        }))()`)
        return value.pages === String(pageCount) && value.path.endsWith('.pdf') ? value : null
      },
      15000
    )
    record(
      '导出摘要从文档派生：页数、默认 300DPI、输出到项目 export/',
      summary.pages === String(pageCount) &&
        summary.quality === 'dpi300' &&
        path.dirname(summary.path) === exportDir &&
        path.basename(summary.path).startsWith('导出项目-'),
      `${summary.pages} 页 · ${summary.quality} · ${path.basename(summary.path)}`
    )

    const metadataText = await editorSession.evaluate(
      `document.querySelector('[data-smoke="export-metadata"]')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    )
    record(
      '导出前展示将写入的 PDF 元数据并声明不含 GPS 与源路径（FR-EXPORT-05）',
      metadataText.includes('导出项目') && metadataText.includes('PhotoZine') && metadataText.includes('不含 GPS'),
      metadataText.slice(0, 120)
    )

    const setQuality = async (quality) => {
      await editorSession.evaluate(`(() => {
        const select = document.querySelector('[data-smoke="export-quality"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
        setter.call(select, ${JSON.stringify(quality)})
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
      const estimate = await waitFor(
        `画质切到 ${quality} 后摘要更新`,
        async () => {
          const value = await editorSession.evaluate(`(() => ({
            quality: document.querySelector('[data-smoke="export-quality"]')?.value ?? '',
            estimate: document.querySelector('[data-smoke="export-estimate"]')?.textContent ?? ''
          }))()`)
          return value.quality === quality ? value : null
        },
        8000
      )
      await waitForSaved(editorSession)
      return estimate.estimate
    }
    const screenEstimate = await setQuality('screen')
    const screenDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const printEstimate = await setQuality('dpi300')
    const numbersOf = (text) => [...text.matchAll(/[\d.]+/g)].map((match) => Number(match[0]))
    const screenHigh = numbersOf(screenEstimate).at(-1) ?? 0
    const printHigh = numbersOf(printEstimate).at(-1) ?? 0
    record(
      '画质切换写入文档，屏幕档的预计体积明显低于 300DPI',
      screenDisk.export.quality === 'screen' && screenHigh > 0 && screenHigh < printHigh,
      `${screenEstimate} < ${printEstimate}`
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="export-start"]').click()`)
    const result = await waitFor(
      '真实导出完成',
      async () => {
        const value = await editorSession.evaluate(`(() => {
          const el = document.querySelector('[data-smoke="export-result"]')
          if (el === null) return null
          return { text: el.innerText.replace(/\\s+/g, ' '), path: el.getAttribute('data-export-path') ?? '' }
        })()`)
        return value
      },
      180000
    )
    if (result.path === '') {
      record('真实导出产出 PDF 文件', false, result.text.slice(0, 200))
      return
    }

    const pdfBytes = await readFile(result.path)
    const pdf = await PDFDocument.load(pdfBytes)
    const contentSizes = pdfPageContentSizes(pdf)
    record(
      '导出的 PDF 可打开、页数与预览一致且没有空白页',
      pdf.getPageCount() === pageCount && contentSizes.every((size) => size > 0),
      `${pdf.getPageCount()} 页 · 内容流 ${contentSizes.join('/')} 字节`
    )
    record(
      '导出结果自检通过：字体全部嵌入、字节落盘',
      result.text.includes(`已导出 ${pageCount} 页`) && result.text.includes('均已嵌入') && pdfBytes.byteLength > 0,
      result.text.slice(0, 120)
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="export-close"]').click()`)
    await waitFor(
      '导出对话框关闭',
      async () =>
        (await editorSession.evaluate(`document.querySelector('dialog[data-smoke="export-dialog"][open]') === null`))
          ? true
          : null,
      8000
    )

    // 像素对比：两边都取预览档、都渲染同一份 `shared/magazine` 版面，只差窗口。
    // 打印入口已无界面入口，按导出同一条 IPC 注入文档快照打开。
    await editorSession.evaluate(`(() => {
      const input = document.querySelector('[data-smoke="preview-jump"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '1')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('[data-smoke="preview-jump-go"]').click()
    })()`)
    await waitFor(
      '预览回到第 1 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes(
          `第 1 / ${pageCount} 页`
        )
          ? true
          : null),
      8000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-actual-size"]').click()`)
    await waitFor(
      '预览切换到 100%',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-zoom"]')?.textContent ?? ''`)).includes('100%')
          ? true
          : null),
      8000
    )
    await editorSession.send('Page.enable')
    await editorSession.send('Emulation.setDeviceMetricsOverride', {
      width: 2400,
      height: 1700,
      deviceScaleFactor: 1,
      mobile: false
    })
    await sleep(500)
    const editorRect = await editorSession.evaluate(`(() => {
      const stage = document.querySelector('[data-smoke="preview-stage"]')
      stage.scrollTop = 0
      stage.scrollLeft = 0
      const page = stage.querySelector('.pz-page')
      const box = page.getBoundingClientRect()
      return { x: box.left, y: box.top, width: box.width, height: box.height }
    })()`)
    const editorShot = await SHARP(await captureClip(editorSession, editorRect)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

    const latest = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    await callInEditor(editorSession, 'print-window:open', { document: latest, tier: 'preview' })
    const target = await waitFor('打印窗口出现', async () => await printTarget(), 20000)
    printSession = await connect(target.webSocketDebuggerUrl)
    await waitFor(
      '打印窗口渲染全部页面且图片就绪',
      async () => {
        const value = await printSession.evaluate(`(() => {
          const pages = document.querySelectorAll('.pz-page')
          const images = [...document.images]
          return {
            pages: pages.length,
            loaded: images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0)
          }
        })()`)
        return value.pages === pageCount && value.loaded ? value : null
      },
      30000
    )
    await printSession.send('Page.enable')
    await printSession.send('Emulation.setDeviceMetricsOverride', {
      width: 900,
      height: 1250,
      deviceScaleFactor: 1,
      mobile: false
    })
    await sleep(500)
    const printRect = await printSession.evaluate(`(() => {
      const box = document.querySelector('.pz-page').getBoundingClientRect()
      return { x: box.left, y: box.top, width: box.width, height: box.height }
    })()`)
    const printShot = await SHARP(await captureClip(printSession, printRect)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

    const ratios = []
    for (const shiftX of [0, 1]) {
      for (const shiftY of [0, 1]) {
        ratios.push(pixelDiffRatio(editorShot, printShot, shiftX, shiftY))
      }
    }
    const bestRatio = Math.min(...ratios)
    const stats = (image) => {
      const channels = image.info.channels
      const pixels = image.info.width * image.info.height
      let white = 0
      let sum = 0
      for (let index = 0; index < pixels; index += 1) {
        const offset = index * channels
        if (image.data[offset] > 245 && image.data[offset + 1] > 245 && image.data[offset + 2] > 245) white += 1
        sum += image.data[offset] + image.data[offset + 1] + image.data[offset + 2]
      }
      return { white: white / pixels, mean: sum / (pixels * 3) }
    }
    const editorStats = stats(editorShot)
    const printStats = stats(printShot)
    record(
      '预览与打印渲染同一份版面，像素差异小于 1%（允许 1px 取整错位）',
      Math.abs(editorShot.info.width - printShot.info.width) <= 1 &&
        Math.abs(editorShot.info.height - printShot.info.height) <= 1 &&
        bestRatio < 0.01,
      `${editorShot.info.width}×${editorShot.info.height} vs ${printShot.info.width}×${printShot.info.height}，差异 ${(bestRatio * 100).toFixed(3)}%；白底 ${(editorStats.white * 100).toFixed(1)}%/${(printStats.white * 100).toFixed(1)}%，均值 ${editorStats.mean.toFixed(1)}/${printStats.mean.toFixed(1)}`
    )
    await editorSession.send('Emulation.clearDeviceMetricsOverride')
    printSession.close()
    printSession = null
    await callInEditor(editorSession, 'print-window:close')
    await waitFor('打印窗口关闭', async () => ((await printTarget()) === undefined ? true : null), 10000)

    // 取消：把页数扩到多批，删掉打印档强制重新派生，确保能落在"进行中"取消
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    const expanded = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const basePages = expanded.pages
    expanded.pages = Array.from({ length: 6 }, () => basePages.map((page) => ({ ...page, id: randomUUID() }))).flat()
    await writeFile(path.join(projectRoot, 'project.json'), JSON.stringify(expanded, null, 2), 'utf8')
    await callInEditor(editorSession, 'project:open', { root: projectRoot })
    await waitFor(
      '预览识别到 36 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes(
          '/ 36'
        )
          ? true
          : null),
      20000
    )
    await rm(path.join(projectRoot, 'derived', 'print'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined)

    const pdfCount = async () => (await readdir(exportDir).catch(() => [])).filter((file) => file.endsWith('.pdf')).length
    const beforeCancel = await pdfCount()
    await editorSession.evaluate(`document.querySelector('[data-smoke="export-open"]').click()`)
    await waitFor(
      '36 页的导出摘要就绪',
      async () => {
        const value = await editorSession.evaluate(`(() => ({
          pages: document.querySelector('[data-smoke="export-pages"]')?.textContent ?? '',
          quality: document.querySelector('[data-smoke="export-quality"]')?.value ?? ''
        }))()`)
        return value.pages === '36' ? value : null
      },
      10000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="export-start"]').click()`)
    await waitFor(
      '导出进入派生或打印阶段',
      async () => {
        const text = await editorSession.evaluate(
          `document.querySelector('[data-smoke="export-progress"]')?.innerText ?? ''`
        )
        return text.length > 0 ? text : null
      },
      30000
    )
    const cancelClicked = await editorSession.evaluate(`(() => {
      const button = document.querySelector('[data-smoke="export-cancel"]')
      if (button === null) return false
      button.click()
      return true
    })()`)
    const cancelled = await waitFor(
      '导出被取消并给出说明',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('[data-smoke="export-result"]')?.innerText ?? ''`)
        return text.includes('已取消导出') ? text : null
      },
      30000
    )
    await sleep(200)
    const leftovers = (await readdir(exportDir)).filter((file) => file.endsWith('.tmp'))
    record(
      '导出进行中可取消，取消后磁盘不增加 PDF 也不留临时文件',
      cancelClicked === true && cancelled.includes('没有留下半成品') && (await pdfCount()) === beforeCancel && leftovers.length === 0,
      `${beforeCancel} → ${await pdfCount()} 个 PDF，临时文件 ${leftovers.length} 个`
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="export-close"]').click()`)
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
  } finally {
    printSession?.close()
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/**
 * T13 的真实环境验收（FR-PHOTO-03/06、FR-SET-02、FR-PROJ-05）：
 * 缓存清理后缩略图自动重建、移除照片可撤销、关闭项目时回收已移除文件、删除项目进回收站。
 */
async function runMaintenanceChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-maint-'))
  const projectRoot = path.join(workspace, '维护项目')
  const cameraCard = path.join(workspace, '相机卡')
  try {
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '维护项目' }), null, 2),
      'utf8'
    )
    const sample = path.join(cameraCard, '维护样本.jpg')
    await SHARP({ create: { width: 600, height: 400, channels: 3, background: '#7d9a6a' } })
      .jpeg({ quality: 80 })
      .toFile(sample)

    const opened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const imported = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: [sample],
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    const photo = (imported.photos ?? [])[0]
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos: imported.photos ?? [] }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const listed = await waitFor(
      '维护项目重新打开后照片回到列表',
      async () => ((await editorSession.evaluate(`document.querySelectorAll('[data-photo-index]').length`)) === 1 ? true : null),
      15000
    )
    record('维护场景：项目重开后照片回到列表', listed === true)

    // 缓存占用与清理（FR-SET-02、FR-PHOTO-06）
    await editorSession.evaluate(`document.querySelector('[data-smoke="open-settings"]').click()`)
    const statsText = await waitFor(
      '设置页给出缓存占用',
      async () => {
        const text = await editorSession.evaluate(
          `document.querySelector('[data-smoke="settings-cache"]')?.textContent ?? ''`
        )
        return text.includes('缓存 ') && text.includes('个文件') ? text : null
      },
      10000
    )
    record('设置页显示缓存占用与整项目占用', statsText.includes('整个项目'), statsText)

    await editorSession.evaluate(`document.querySelector('[data-smoke="settings-clear"]').click()`)
    await waitFor(
      '缓存清理确认框出现',
      async () =>
        (await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]') !== null`))
          ? true
          : null
    )
    await confirmOpenDialog(editorSession)
    const clearedText = await waitFor(
      '缓存清理完成',
      async () => {
        const state = await editorSession.evaluate(`(() => ({
          notice: document.querySelector('[data-smoke="settings-notice"]')?.textContent ?? '',
          error: document.querySelector('[data-smoke="settings-error"]')?.textContent ?? '',
          dialogs: [...document.querySelectorAll('dialog[open]')].map((dialog) => dialog.querySelector('h2')?.textContent ?? '')
        }))()`)
        if (state.error !== '') throw new Error(`清理缓存失败：${state.error}`)
        if (state.notice.includes('已清理')) return { text: state.notice }
        if (!state.dialogs.includes('清理派生图缓存')) {
          throw new Error(`确认框已关闭但既没有结果也没有报错（打开中：${state.dialogs.join(' / ')}）`)
        }
        return null
      },
      10000
    )
    record('清理缓存给出扣减结果并触发重建', clearedText.text.includes('已清理'), clearedText.text)

    const rebuilt = await waitFor(
      '缩略图自动重建',
      async () =>
        (await readdir(path.join(projectRoot, 'thumbnails')).catch(() => [])).some((name) => name.endsWith('.jpg'))
          ? true
          : null,
      30000
    )
    record('清理缓存后缩略图按需自动重建（T4-CACHE）', rebuilt === true)

    await editorSession.evaluate(`document.querySelector('[data-smoke="settings-close"]').click()`)
    await waitFor(
      '设置关闭',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="settings-dialog"][open]') === null`))
          ? true
          : null
    )

    // 移除照片 + 撤销（FR-PHOTO-03、FR-EDIT-01）
    const removeViaDelete = async () => {
      await editorSession.evaluate(
        `document.querySelector('[data-photo-index="0"]').querySelector('[data-smoke="photo-pick"]').click()`
      )
      await editorSession.evaluate(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))`
      )
      await waitFor(
        '移除确认框出现',
        async () =>
          (await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]') !== null`))
            ? true
            : null
      )
      await confirmOpenDialog(editorSession)
    }

    await removeViaDelete()
    const removed = await waitFor(
      '照片计数归零',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('[data-smoke="photo-count"]')?.textContent ?? ''`)
        return text.includes('0 张') ? text : null
      },
      10000
    )
    record('Delete 移除照片：确认后计入文档', removed.includes('0 张'), removed)
    await waitForSaved(editorSession)

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    const restored = await waitFor(
      '撤销恢复照片',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('[data-smoke="photo-count"]')?.textContent ?? ''`)
        return text.includes('1 张') ? text : null
      },
      10000
    )
    record('移除照片可用 Ctrl+Z 撤销', restored.includes('1 张'), restored)
    await waitForSaved(editorSession)

    await editorSession.evaluate(`document.querySelector('[data-smoke="close-project"]').click()`)
    await waitFor(
      '关闭项目',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="project-name"]') === null`)) ? true : null,
      15000
    )
    record(
      '撤销后的照片文件在关闭项目时不会被回收',
      photo !== undefined && (await exists(path.join(projectRoot, 'photos', photo.fileName)))
    )

    // 真正移除后关闭项目：文件进入系统回收站（photos/ 里消失）
    await callInEditor(editorSession, 'project:open', { root: projectRoot })
    await waitFor(
      '重开项目后照片回到列表',
      async () => ((await editorSession.evaluate(`document.querySelectorAll('[data-photo-index]').length`)) === 1 ? true : null),
      15000
    )
    await removeViaDelete()
    await waitFor(
      '照片计数再次归零',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('[data-smoke="photo-count"]')?.textContent ?? ''`)
        return text.includes('0 张') ? text : null
      },
      10000
    )
    await waitForSaved(editorSession)
    await editorSession.evaluate(`document.querySelector('[data-smoke="close-project"]').click()`)
    await waitFor(
      '关闭项目以触发回收',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="project-name"]') === null`)) ? true : null,
      15000
    )
    record(
      '关闭项目时已移除照片的拷贝进入回收站',
      photo !== undefined && (await exists(path.join(projectRoot, 'photos', photo.fileName))) === false
    )

    // 删除项目（FR-PROJ-05）：输入项目名后才放行，默认进回收站
    await callInEditor(editorSession, 'project:open', { root: projectRoot })
    await waitFor(
      '删除前项目处于打开状态',
      async () => ((await editorSession.evaluate(`document.querySelector('[data-smoke="project-name"]') !== null`)) ? true : null),
      15000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="open-settings"]').click()`)
    await waitFor(
      '设置页打开',
      async () =>
        (await editorSession.evaluate(`document.querySelector('[data-smoke="settings-dialog"][open]') !== null`)) ? true : null
    )
    await editorSession.evaluate(`(() => {
      const input = document.querySelector('[data-smoke="settings-delete-name"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '维护项目')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    const deleteEnabled = await waitFor(
      '输入正确项目名后删除按钮可用',
      async () => ((await editorSession.evaluate(`document.querySelector('[data-smoke="settings-delete-go"]')?.disabled === false`)) ? true : null),
      5000
    )
    record('删除项目要求输入项目名确认', deleteEnabled === true)

    await editorSession.evaluate(`document.querySelector('[data-smoke="settings-delete-go"]').click()`)
    const trashed = await waitFor('项目文件夹进入回收站', async () => ((await exists(projectRoot)) ? null : true), 15000)
    record('删除项目：关闭后文件夹完整进入回收站', trashed === true)
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

const app = launchApp()
let editorSession = null
let interruption = null

try {
  const target = await waitFor('编辑器窗口', async () => await editorTarget())
  editorSession = await connect(target.webSocketDebuggerUrl)

  const info = await callInEditor(editorSession, 'app:get-info')
  record('主进程 → 渲染进程的 IPC 往返', typeof info.version === 'string' && info.version !== '')

  await runImportChecks(editorSession)
  await runOrderChecks(editorSession)
  await runHistoryChecks(editorSession)
  await runFreeLayoutChecks(editorSession)
  await runExportChecks(editorSession)
  await runMaintenanceChecks(editorSession)
} catch (error) {
  interruption = error
  if (editorSession) {
    const text = await editorSession.evaluate('document?.body ? document.body.innerText : "<文档未就绪>"').catch(() => '<无法读取>')
    console.error(`界面当前内容：\n${String(text).slice(0, 600)}`)
  }
} finally {
  editorSession?.close()
  stopApp(app)
}

for (const check of checks) {
  console.log(`${check.pass ? '通过' : '失败'}  ${check.name}${check.detail ? `  [${check.detail}]` : ''}`)
}

if (interruption) {
  console.error(`冒烟中断：${interruption.message}`)
  process.exitCode = 1
} else if (checks.some((check) => !check.pass)) {
  console.error('冒烟未通过')
  process.exitCode = 1
} else {
  console.log(`冒烟通过：${checks.length} 项`)
}
