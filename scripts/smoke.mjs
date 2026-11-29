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

    await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]').click()`)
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
 * T5 的真实环境验收（需求文档 FR-DESC-01，总体设计稿 D-07、§4.4）：
 * 描述编辑器作用在真实照片与真实磁盘上，按键、工具条、粘贴、超限都走浏览器的编辑通路，
 * 断言只认**落盘后的契约结构**与编辑现场的复原结果，不看观感（AGENTS.md §7.4）。
 */

/** 编辑现场的可断言部分：文本、字数行、提示语、越界样式的痕迹与段落对齐 */
async function descState(editorSession) {
  return editorSession.evaluate(
    `(() => {
      const el = document.querySelector('[data-smoke="desc-editor"]')
      if (el === null) return null
      const paragraphs = [...el.children]
      return {
        text: el.innerText.replace(/\\n+$/, ''),
        count: document.querySelector('[data-smoke="desc-count"]')?.textContent ?? '',
        notice: document.querySelector('[data-smoke="desc-notice"]')?.textContent ?? '',
        target: document.querySelector('[data-smoke="desc-target"]')?.textContent ?? '',
        links: el.querySelectorAll('a').length,
        underlines: el.querySelectorAll('u').length,
        colors: paragraphs.concat([...el.querySelectorAll('*')]).filter((node) => /color/i.test(node.getAttribute('style') ?? '')).length,
        aligns: paragraphs.map((node) => getComputedStyle(node).textAlign)
      }
    })()`
  )
}

/**
 * 驱动一次真实编辑：焦点给到编辑区，光标与选区用 DOM Range 摆好，
 * 内容改动一律用浏览器自己的编辑命令（`insertText` / `bold` / `insertParagraph`…），
 * 因此 `beforeinput` → `input` → 解析 → 命令入口这条链与用户按键完全同路径。
 */
async function editInEditor(editorSession, body) {
  await editorSession.evaluate(
    `(() => {
      const el = document.querySelector('[data-smoke="desc-editor"]')
      if (el === null) throw new Error('描述编辑器没有挂载')
      el.focus()
      const set = (range) => {
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      }
      const toEnd = () => {
        const range = document.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
        set(range)
      }
      const select = (node, from, to) => {
        const range = document.createRange()
        range.setStart(node, from)
        range.setEnd(node, to)
        set(range)
      }
      // 按字选区必须落在文本节点上：浏览器加粗后段落里可能是标记元素，元素上的偏移是子节点序号
      const textNode = (root) => document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()
      ${body}
    })()`
  )
  await sleep(80)
}

/**
 * 真按键：经 CDP `Input.dispatchKeyEvent` 打进渲染进程，与用户键盘同一条路。
 * 输入闸门的断言（超上限、能力集之外的样式）必须走这里 —— `execCommand` 不派发 `beforeinput`，
 * 拿它测闸门只会测到假阴性；能用 `execCommand` 测的都是"改动本身"，不是"该不该拦"。
 */
async function pressKey(editorSession, key, { code, vk, text, modifiers = 0 }) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
  await editorSession.send('Input.dispatchKeyEvent', text === undefined ? { ...base, type: 'keyDown' } : { ...base, type: 'keyDown', text })
  await editorSession.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
  await sleep(80)
}

async function waitForNotice(editorSession, keyword) {
  return waitFor(
    `描述编辑器给出"${keyword}"的提示`,
    async () => {
      const text = (await descState(editorSession))?.notice ?? ''
      return text.includes(keyword) ? text : null
    },
    8000
  )
}

async function runDescriptionChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-desc-'))
  try {
    const projectRoot = path.join(workspace, '描述项目')
    const cameraCard = path.join(workspace, '相机卡')
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '描述项目' }), null, 2),
      'utf8'
    )
    const first = path.join(cameraCard, '海边 日落.jpg')
    const second = path.join(cameraCard, '山雾 清晨.png')
    await SHARP({ create: { width: 420, height: 280, channels: 3, background: '#8aa6c8' } }).jpeg({ quality: 80 }).toFile(first)
    await SHARP({ create: { width: 300, height: 400, channels: 3, background: '#9fc08a' } }).png().toFile(second)

    const opened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const imported = await callInEditor(editorSession, 'photo:import', {
      requestId: randomUUID(),
      root: projectRoot,
      files: [first, second],
      duplicatePolicy: 'ask',
      existingHashes: []
    })
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: {
        ...opened.project.document,
        // 给两张照片补上拍摄信息，供 FR-DESC-02 的"插入拍摄信息"断言使用（导入的合成图没有 EXIF）
        photos: imported.photos.map((photo) => ({
          ...photo,
          takenAt: '2026-10-01T12:00:00.000Z',
          camera: 'iPhone 15 Pro'
        }))
      }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    await callInEditor(editorSession, 'project:open', { root: projectRoot })

    const pickRow = async (index) => {
      await editorSession.evaluate(
        `document.querySelector('[data-photo-index="${index}"]').querySelector('[data-smoke="photo-pick"]').click()`
      )
      // 等身份行切过去再留一拍：编辑现场的重建是挂载后的副作用，不能抢在它前面读
      await waitFor(
        `描述编辑器切到第 ${index + 1} 张`,
        async () => {
          const state = await descState(editorSession)
          return state !== null && state.target.startsWith(`第 ${index + 1} 张`) ? true : null
        },
        10000
      )
      await sleep(150)
    }
    const readDisk = async () => JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const diskBlocks = async () => (await readDisk()).photos[0].description.blocks

    await pickRow(0)
    const start = await descState(editorSession)
    record(
      '选中照片即接管它的描述，空描述显示 0 字并说清在编辑第几张',
      start.text === '' && start.count === '0 / 2000 字' && start.target.startsWith('第 1 张'),
      `${start.count} · ${start.target}`
    )

    await editInEditor(editorSession, `toEnd(); document.execCommand('insertText', false, '海边的清晨')`)
    await waitForSaved(editorSession)
    const typed = await diskBlocks()
    record(
      '键入的文字经解析落进项目文件，形状就是契约的段落与片段',
      typed.length === 1 && typed[0].runs.length === 1 && typed[0].runs[0].text === '海边的清晨',
      JSON.stringify(typed)
    )

    await editInEditor(editorSession, `select(textNode(el.querySelector('p')), 0, 2); document.execCommand('bold')`)
    await waitForSaved(editorSession)
    const bolded = await diskBlocks()
    record(
      '选区加粗落成片段的 bold 标记，切在片段边界上不丢字',
      bolded[0].runs[0]?.text === '海边' &&
        bolded[0].runs[0]?.bold === true &&
        bolded[0].runs[1]?.text === '的清晨' &&
        bolded[0].runs[1]?.bold === undefined,
      JSON.stringify(bolded[0].runs)
    )

    await editInEditor(editorSession, `toEnd(); document.querySelector('[data-smoke="desc-justifyCenter"]').click()`)
    await waitForSaved(editorSession)
    const centered = await diskBlocks()
    record('工具条的对齐按钮改的是段落对齐，不是字符标记', centered[0].align === 'center', JSON.stringify(centered[0].align))

    await editInEditor(
      editorSession,
      `toEnd(); document.execCommand('insertParagraph'); document.execCommand('insertText', false, '山雾还没散')`
    )
    await waitForSaved(editorSession)
    const twoBlocks = await diskBlocks()
    record('回车另起一段，段与段在契约里是并列的块', twoBlocks.length === 2, `共 ${twoBlocks.length} 段`)

    await editInEditor(
      editorSession,
      `toEnd(); document.execCommand('insertLineBreak'); document.execCommand('insertText', false, '风很大')`
    )
    await waitForSaved(editorSession)
    const broken = await diskBlocks()
    record(
      'Shift+回车是段内软换行，只给下一段开头记一笔，不另起一段',
      broken.length === 2 && broken[1].runs.some((run) => run.breakBefore === true),
      JSON.stringify(broken[1].runs)
    )

    await editInEditor(
      editorSession,
      `toEnd()
      const store = new DataTransfer()
      store.setData('text/html', '<p style="color: #ff0000"><b>红字</b> <a href="https://example.com">链接</a></p><p>另一段</p>')
      store.setData('text/plain', '红字 链接\\n另一段')
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: store }))`
    )
    await waitForSaved(editorSession)
    const pasted = await descState(editorSession)
    const pastedBlocks = await diskBlocks()
    const pastedText = JSON.stringify(pastedBlocks)
    record(
      '粘贴只取纯文本并保留段落切分，颜色与链接进不了编辑现场也进不了项目文件',
      pasted.links === 0 &&
        pasted.colors === 0 &&
        pastedText.includes('红字 链接') &&
        pastedBlocks.some((block) => block.runs.some((run) => run.text === '另一段')) &&
        !pastedText.includes('example.com'),
      `${pasted.links} 个链接 / ${pasted.colors} 处颜色 / ${pasted.text.replace(/\n/g, ' ⏎ ')}`
    )

    await editInEditor(editorSession, `toEnd()`)
    await pressKey(editorSession, 'x', { code: 'KeyX', vk: 88, text: 'x' })
    await waitForSaved(editorSession)
    const keyed = await descState(editorSession)
    const keyedBlocks = await diskBlocks()
    const lastRun = keyedBlocks.at(-1).runs.at(-1)
    record(
      '真键盘敲一个字也解析入库，输入闸门没有误拦正常打字',
      lastRun.text === '另一段x' && keyed.notice === '',
      JSON.stringify(lastRun)
    )

    const baseline = await descState(editorSession)
    const baselineDisk = JSON.stringify(await diskBlocks())

    await editInEditor(
      editorSession,
      `toEnd()
      const bulk = new DataTransfer()
      bulk.setData('text/plain', '一'.repeat(2500))
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: bulk }))`
    )
    const overflowNotice = await waitForNotice(editorSession, '超过 2000 字上限')
    const afterOverflow = await descState(editorSession)
    record(
      '超过 2000 字的粘贴整个拦在门外：不写盘、不静默截断，并说清下一步',
      afterOverflow.text === baseline.text &&
        afterOverflow.count === baseline.count &&
        JSON.stringify(await diskBlocks()) === baselineDisk,
      `${afterOverflow.count} · ${overflowNotice}`
    )

    await editInEditor(editorSession, `select(textNode(el.querySelector('p')), 0, 2)`)
    await pressKey(editorSession, 'u', { code: 'KeyU', vk: 85, modifiers: 2 })
    const underlineNotice = await waitForNotice(editorSession, '进不了项目文件')
    const afterUnderline = await descState(editorSession)
    record(
      'Ctrl+U 这类能力集之外的样式在输入边界就被拒，编辑现场不留存不下的半成品',
      afterUnderline.underlines === 0 &&
        afterUnderline.text === baseline.text &&
        JSON.stringify(await diskBlocks()) === baselineDisk,
      underlineNotice
    )

    await pickRow(1)
    const other = await descState(editorSession)

    // FR-DESC-02：在已有文字后插入"日期 · 相机"，不覆盖原有内容
    await editInEditor(editorSession, `toEnd(); document.execCommand('insertText', false, '图注')`)
    await waitForSaved(editorSession)
    await editorSession.evaluate(`document.querySelector('[data-smoke="desc-insert-shooting"]').click()`)
    await waitForSaved(editorSession)
    const insertedBlocks = (await readDisk()).photos[1].description.blocks
    const insertedText = JSON.stringify(insertedBlocks)
    record(
      '插入拍摄信息把时间与相机写进描述且不覆盖已有内容（FR-DESC-02）',
      insertedText.includes('图注') && insertedText.includes('2026年10月1日 · iPhone 15 Pro'),
      insertedText
    )

    await pickRow(0)
    const back = await descState(editorSession)
    record(
      '换照片时编辑现场整份重建，各张的内容互不残留',
      other.text === '' && other.count === '0 / 2000 字' && back.text === baseline.text,
      JSON.stringify({ other: other.text, back: back.text })
    )

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    const reopened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    await waitFor(
      '重开后列表渲染完成',
      async () => (((await editorSession.evaluate(`document.querySelectorAll('[data-photo-index]').length`)) === 2) ? true : null),
      12000
    )
    await pickRow(0)
    const revived = await descState(editorSession)
    const diskNow = JSON.stringify(reopened.project.document.photos[0].description.blocks)
    record(
      '关闭再重开，描述一字不差地回来，段落对齐在编辑现场复原（T5 出口标准）',
      revived.text === baseline.text && revived.aligns[0] === 'center' && diskNow === JSON.stringify(await diskBlocks()),
      `${revived.aligns.join('/')} · ${revived.text.replace(/\n/g, ' ⏎ ')}`
    )

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/**
 * T6 的真实环境验收（总体设计稿 §4.1、§4.5，AGENTS.md §3.7）：打印入口以随包模板 + 真实派生图
 * 渲染真实文档，断言页数、mm 几何、内置字体确实加载、取图走 `pzfile` 且打印入口里没有叠加层。
 *
 * 自动排版属 T7，这里把 `pages` 当作**外部改动**写进项目文件再重开：
 * 读的仍是应用的迁移 + 契约 + 不变式通路，渲染的仍是唯一那份版面实现，没有为评审另开一条路。
 */
async function runLayoutChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-layout-'))
  const projectRoot = path.join(workspace, '版面项目')
  const cameraCard = path.join(workspace, '相机卡')
  let printSession = null
  try {
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '编辑留白 · 版面', subtitle: '一页一景' }), null, 2),
      'utf8'
    )

    const sources = []
    for (const [index, shape] of SAMPLE_SHAPES.entries()) {
      const file = path.join(cameraCard, shape.file)
      sources.push(file)
      await SHARP({
        create: { width: shape.width, height: shape.height, channels: 3, background: `hsl(${shape.hue} 45% ${34 + index * 4}%)` }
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
    const photoIds = imported.photos.map((photo) => photo.id)
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos: imported.photos }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })

    // 版式夹具按"照片在数组里的序号"选图，槽位内容才与模板声明的朝向对得上；
    // 描述也一并补上，版面里的粗体/斜体才有东西可渲染（导入的照片本身没有描述）
    const disk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    disk.photos = disk.photos.map((photo, index) => ({ ...photo, description: sampleDescription(index) }))
    disk.pages = fixturePages(photoIds)
    await writeFile(path.join(projectRoot, 'project.json'), JSON.stringify(disk, null, 2), 'utf8')

    const reopened = await callInEditor(editorSession, 'project:open', { root: projectRoot })
    const pages = reopened.project.document.pages.length
    record('夹具页序列通过契约与不变式校验', reopened.kind === 'opened' && pages === 6, `打开 ${reopened.kind}，${pages} 页`)

    await editorSession.evaluate(`document.querySelector('[data-smoke="open-print"]').click()`)
    const target = await waitFor('打印窗口出现', async () => await printTarget())
    record('编辑器与打印两个窗口同时存在', true, `print windowId=${target.id.slice(0, 8)}`)
    printSession = await connect(target.webSocketDebuggerUrl)

    const printState = await waitFor('打印窗口版面与图片就绪', async () => {
      const value = await printSession.evaluate(`document && document.body ? ({
        pages: document.querySelectorAll('.pz-page').length,
        overlays: document.querySelectorAll('.pz-editor-only').length,
        pageWidthPx: Math.round(parseFloat(getComputedStyle(document.querySelector('.pz-page')).width) * 100) / 100,
        slotWidthsPx: [...new Set([...document.querySelectorAll('.pz-slot')].map((el) => Math.round(parseFloat(getComputedStyle(el).width) * 100) / 100))].sort((a, b) => a - b),
        textFont: getComputedStyle(document.querySelector('.pz-text')).fontFamily,
        textSizePx: Math.round(parseFloat(getComputedStyle(document.querySelector('.pz-text')).fontSize) * 100) / 100,
        serif400: document.fonts.check('4.6mm "PZ Serif"'),
        serif700: document.fonts.check('11mm "PZ Serif"'),
        loadedFamilies: [...document.fonts].map((face) => face.family + ' ' + face.weight + ' ' + face.status),
        images: document.images.length,
        imagesLoaded: [...document.images].length > 0 && [...document.images].every((img) => img.complete && img.naturalWidth > 0),
        imageRoots: [...new Set([...document.images].map((img) => new URL(img.src).hostname))],
        strongCount: document.querySelectorAll('.pz-text strong').length,
        emCount: document.querySelectorAll('.pz-text em').length,
        folioCount: [...document.querySelectorAll('.pz-text')].filter((el) => /^\\d+$/.test(el.textContent.trim())).length
      }) : null`)
      return value && value.pages === 6 && value.imagesLoaded ? value : null
    })

    record('打印入口按文档渲染 6 个版面页', printState.pages === pages, `实际 ${printState.pages} 页`)
    record('打印入口不渲染编辑器叠加层', printState.overlays === 0, `叠加层 ${printState.overlays} 个`)
    // mm → px 的唯一换算（96dpi）：210mm 页宽与 80/126/166mm 三种槽位宽都要分毫不差，
    // 换算走样（视口单位、zoom、被继承的 UI 字号）都会在这里露出来
    const MM = 96 / 25.4
    record('页宽按 mm 生效（210mm）', Math.abs(printState.pageWidthPx - 210 * MM) < 0.6, `${printState.pageWidthPx}px`)
    const wantSlots = [80, 126, 166, 210]
    const slotOk =
      printState.slotWidthsPx.length === wantSlots.length &&
      wantSlots.every((mm) => printState.slotWidthsPx.some((px) => Math.abs(px - mm * MM) < 0.6))
    record('四种槽位宽都按 mm 生效（80/126/166/210mm）', slotOk, printState.slotWidthsPx.join(', '))
    record(
      '版面字体是内置的 PZ Serif 而非系统字体',
      printState.textFont.includes('PZ Serif') && printState.serif400 === true && printState.serif700 === true,
      `${printState.textFont}；已加载 ${printState.loadedFamilies.join(' / ')}`
    )
    record('字号按 mm 生效（正文 4.6mm 的首个文字块）', printState.textSizePx > 10, `${printState.textSizePx}px`)
    record('经 pzfile 项目根取派生图', printState.imagesLoaded === true && printState.imageRoots.length === 1 && printState.imageRoots[0] === 'project', `${printState.images} 张，根 ${printState.imageRoots.join(',')}`)
    record('富文本的粗体与斜体进到版面 DOM', printState.strongCount > 0 && printState.emCount > 0, `strong ${printState.strongCount}，em ${printState.emCount}`)
    record('页码按模板声明渲染且封面不排页码', printState.folioCount === pages - 1, `页码 ${printState.folioCount} 处 / ${pages} 页`)

    const eventLine = await waitFor('打印窗口回执广播回编辑器', async () => {
      const lines = await editorSession.evaluate(
        `document ? [...document.querySelectorAll('[data-smoke="events"] li')].map((li) => li.textContent) : []`
      )
      return lines.find((line) => line.includes(`渲染 ${pages} 页`)) ?? null
    })
    record('渲染进程 → 主进程 → 另一窗口的事件链', true, eventLine)

    await editorSession.evaluate(`document.querySelector('[data-smoke="close-print"]').click()`)
    await waitFor('打印窗口关闭', async () => ((await printTarget()) === undefined ? true : null), 10000)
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

/**
 * T10 的真实环境验收（需求文档 FR-PREVIEW-01…04、FR-LAYOUT-02/03，总体设计稿 §4.1）：
 * 预览面板渲染随包模板的真实版面，缩放只改预览比例，翻页/跳页、槽位选择与裁切手柄都作用在
 * 真实项目文件上；自动排版与换版式经确认后落盘。断言只看 DOM 契约、mm 几何与磁盘字节，
 * 不做像素与观感判定（AGENTS.md §7.4）。
 */
async function runPreviewChecks(editorSession) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'pz-smoke-preview-'))
  const projectRoot = path.join(workspace, '预览项目')
  const cameraCard = path.join(workspace, '相机卡')
  try {
    await mkdir(projectRoot, { recursive: true })
    await mkdir(cameraCard, { recursive: true })
    await writeFile(
      path.join(projectRoot, 'project.json'),
      JSON.stringify(emptyProject({ name: '预览项目', subtitle: '与导出一致' }), null, 2),
      'utf8'
    )

    const sources = []
    for (const [index, shape] of SAMPLE_SHAPES.entries()) {
      const file = path.join(cameraCard, shape.file)
      sources.push(file)
      await SHARP({
        create: { width: shape.width, height: shape.height, channels: 3, background: `hsl(${shape.hue} 45% ${34 + index * 3}%)` }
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
    const photoIds = imported.photos.map((photo) => photo.id)
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos: imported.photos }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    await callInEditor(editorSession, 'project:open', { root: projectRoot })

    const empty = await waitFor(
      '预览面板进入空页面状态',
      async () => {
        const value = await editorSession.evaluate(`(() => ({
          stage: document.querySelector('[data-smoke="preview-stage"]')?.textContent ?? '',
          counter: document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? '',
          enabled: document.querySelector('[data-smoke="preview-auto-layout"]')?.disabled === false
        }))()`)
        return value.stage.includes('自动排版') ? value : null
      },
      15000
    )
    record(
      '没有页面时预览说清下一步，自动排版按钮可用',
      empty.enabled && empty.counter.includes('0 / 0'),
      `${empty.counter} · ${empty.stage.slice(0, 40)}`
    )

    // T7-UI：自动排版是覆盖手写顺序的高风险操作，必须先确认、再经命令入口落盘
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-auto-layout"]').click()`)
    const previewDialog = await waitFor(
      '自动排版先弹确认框',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('dialog[open]')?.innerText ?? null`)
        return text === null ? null : text
      },
      8000
    )
    record(
      '自动排版确认框说清页数并说明可撤销',
      previewDialog.includes('将按当前顺序排成') && previewDialog.includes('Ctrl+Z'),
      previewDialog.replace(/\s+/g, ' ').slice(0, 120)
    )
    await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]').click()`)
    const emptyLayoutNotice = await waitFor(
      '自动排版完成并刷新预览',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('[data-smoke="preview-notice"]')?.textContent ?? ''`)
        return text.includes('已排成') ? text : null
      },
      12000
    )
    await waitForSaved(editorSession)
    const emptyLaidOut = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '自动排版从无到有生成页面并落盘',
      emptyLaidOut.pages.length > 1 && emptyLayoutNotice.includes('已排成'),
      `${emptyLaidOut.pages.length} 页 · ${emptyLayoutNotice}`
    )

    /*
     * FR-PHOTO-05：把当前照片设为封面后，它必须同时出现在两处 ——
     * 第 1 页封面（文字是项目名与副标题）与它自己顺序上的那一页（文字是它的描述）。
     * 以前封面会把那张照片从正文序列里抽走，它的描述因此永远不显示。
     */
    const coverIndex = 2
    const coverId = photoIds[coverIndex]
    const coverFile = SAMPLE_SHAPES[coverIndex].file
    const jumpTo = async (page) => {
      await editorSession.evaluate(`(() => {
        const input = document.querySelector('[data-smoke="preview-jump"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, '${page}')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        document.querySelector('[data-smoke="preview-jump-go"]').click()
      })()`)
      return waitFor(
        `预览翻到第 ${page} 页`,
        async () =>
          ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes(
            `第 ${page} /`
          )
            ? true
            : null),
        8000
      )
    }
    const currentPageText = async () =>
      editorSession.evaluate(
        `document.querySelector('[data-smoke="preview-page"] .pz-page')?.innerText.replace(/\\s+/g, ' ') ?? ''`
      )

    await editorSession.evaluate(
      `document.querySelector('[data-photo-index="${coverIndex}"]').querySelector('[data-smoke="photo-pick"]').click()`
    )
    // 详情面板要真切到这一张再点：`aria-pressed=false` 对任何非封面照片都成立，
    // 只看它会把上一张设成封面（面板还没换过来时点下去就是这个结果）
    await waitFor(
      '详情面板切到要设为封面的那张',
      async () => {
        // 文件名是输入框（`innerText` 看不见 input），且只放主名，扩展名单独一段
        const name = await editorSession.evaluate(
          `document.querySelector('[data-smoke="photo-detail"] input[aria-label="照片文件名"]')?.value ?? ''`
        )
        return name === coverFile.replace(/\.[^.]+$/, '') ? true : null
      },
      8000
    )
    await waitFor(
      '详情面板出现封面开关',
      async () =>
        (await editorSession.evaluate(
          `document.querySelector('[data-smoke="photo-cover-toggle"]')?.getAttribute('aria-pressed') === 'false'`
        ))
          ? true
          : null,
      8000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="photo-cover-toggle"]').click()`)
    await waitFor(
      '封面写入项目文件',
      async () =>
        JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).meta.coverPhotoId === coverId
          ? true
          : null,
      15000
    )

    // 给它一段描述：这样"描述有没有地方显示"才是看得见的事，而不是只比对了文字块绑定
    const coverCaption = '这张被设成封面，它的描述应当留在自己那一页上。'
    await editorSession.evaluate(`(() => {
      const el = document.querySelector('[data-smoke="desc-editor"]')
      if (el === null) throw new Error('描述编辑器没有挂载')
      el.focus()
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    })()`)
    await editorSession.send('Input.insertText', { text: coverCaption })
    await waitForSaved(editorSession)

    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-auto-layout"]').click()`)
    await waitFor(
      '排版确认框出现',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]') !== null`))
          ? true
          : null),
      8000
    )
    await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]').click()`)
    const coverLayout = await waitFor(
      '封面照片出现在第 1 页与它自己那一页',
      async () => {
        const disk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
        const coverPage = disk.pages[0]
        const bodyIndex = disk.pages.findIndex(
          (page, index) => index > 0 && page.slots.some((slot) => slot.photoId === coverId)
        )
        return coverPage?.slots[0]?.photoId === coverId && bodyIndex > 0 ? { disk, bodyIndex } : null
      },
      15000
    )
    const coverBody = coverLayout.disk.pages[coverLayout.bodyIndex]
    const describedOnOwnPage = coverBody.texts.some(
      (text) => text.kind === 'photo-description' && text.photoId === coverId
    )
    const distinctPhotos = new Set(
      coverLayout.disk.pages.flatMap((page) => page.slots.map((slot) => slot.photoId)).filter((id) => id !== null)
    )
    record(
      '设为封面后：第 1 页是封面，它自己那一页仍在且绑着描述（FR-PHOTO-05）',
      coverLayout.disk.pages[0].patternId.includes('cover') &&
        describedOnOwnPage &&
        distinctPhotos.size === photoIds.length,
      `封面用第 ${coverIndex + 1} 张 · 正文第 ${coverLayout.bodyIndex + 1} 页 · 全书 ${distinctPhotos.size}/${photoIds.length} 张`
    )

    // 封面页配的是项目名与副标题（不是这张照片的描述）
    await jumpTo(1)
    const coverPageText = await waitFor(
      '翻回第 1 页读封面文字',
      async () => {
        const text = await currentPageText()
        return text.includes('预览项目') ? text : null
      },
      8000
    )
    record(
      '封面页显示项目名与副标题，不抢这张照片的描述',
      coverPageText.includes('预览项目') && coverPageText.includes('与导出一致') && !coverPageText.includes(coverCaption),
      coverPageText.slice(0, 60)
    )

    // 它自己那一页：渲染出来的字必须是它的描述（绑定对了不算数，看得见才算）
    await jumpTo(coverLayout.bodyIndex + 1)
    const ownPageText = await waitFor(
      '翻到封面照片自己那一页读描述',
      async () => {
        const text = await currentPageText()
        return text.includes(coverCaption) ? text : null
      },
      8000
    )
    record(
      '封面照片自己那一页上印着它的描述（FR-PHOTO-05 的用户可见结果）',
      ownPageText.includes(coverCaption),
      ownPageText.slice(0, 60)
    )

    // 回到第 1 页，再点一次改回自动：封面引用清空，正文序列不受影响
    await jumpTo(1)
    await editorSession.evaluate(`document.querySelector('[data-smoke="photo-cover-toggle"]').click()`)
    await waitFor(
      '取消封面写回项目文件',
      async () =>
        JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).meta.coverPhotoId === null
          ? true
          : null,
      15000
    )
    record('再点一次取消封面，coverPhotoId 回到未指定', true)

    // T6-SETTINGS：页面尺寸与页码都经 documentCommands 写入文档，尺寸变更要重排并刷新预览
    const templateOptions = await editorSession.evaluate(
      `document.querySelectorAll('[data-smoke="page-template"] option').length`
    )
    record('页面设置列出随包模板（FR-LAYOUT-04）', templateOptions >= 2, `${templateOptions} 个模板`)

    const applyPageSize = async (size) => {
      await editorSession.evaluate(`(() => {
        const select = document.querySelector('[data-smoke="page-size"]')
        select.value = '${size}'
        select.dispatchEvent(new Event('change', { bubbles: true }))
        document.querySelector('[data-smoke="page-apply"]').click()
      })()`)
      await waitFor(
        '页面设置确认框出现',
        async () => ((await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]') !== null`)) ? true : null)
      )
      await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]').click()`)
      const text = await waitFor(
        '页面设置应用完成',
        async () => {
          const notice = await editorSession.evaluate(`document.querySelector('[data-smoke="page-settings-notice"]')?.textContent ?? ''`)
          return notice.includes('已排成') ? notice : null
        },
        15000
      )
      await waitForSaved(editorSession)
      return text
    }

    const landscapeNotice = await applyPageSize('A4-landscape')
    const landscapeDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const landscapeWidth = await editorSession.evaluate(`(() => {
      const page = document.querySelector('[data-smoke="preview-page"] .pz-page')
      return page === null ? 0 : parseFloat(getComputedStyle(page).width)
    })()`)
    record(
      '切到 A4 横版：文档落盘、页面重排、预览按 297mm 出框',
      landscapeDisk.layout.pageSize === 'A4-landscape' &&
        landscapeDisk.pages.every((page) => page.patternId.endsWith('-landscape')) &&
        Math.abs(landscapeWidth - 297 * (96 / 25.4)) < 0.6 &&
        landscapeNotice.includes('Ctrl+Z'),
      `${landscapeDisk.pages.length} 页 · ${landscapeWidth.toFixed(1)}px · ${landscapeNotice}`
    )

    await applyPageSize('A4-portrait')
    const portraitDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record('切回 A4 纵版：版面与落盘同步恢复', portraitDisk.layout.pageSize === 'A4-portrait')

    await editorSession.evaluate(`document.querySelector('[data-smoke="page-numbers"]').click()`)
    await waitForSaved(editorSession)
    const numbersOff = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record('页码开关经唯一写入口落盘', numbersOff.layout.showPageNumbers === false)
    await editorSession.evaluate(`document.querySelector('[data-smoke="page-numbers"]').click()`)
    await waitForSaved(editorSession)

    // T5-CAPACITY：描述面板按照片所在页给出"本页约可容纳 N 字"（封面页没有描述块，逐张找到有容量的那张）
    const rowCount = await editorSession.evaluate(`document.querySelectorAll('[data-photo-index]').length`)
    let capacityHint = ''
    for (let index = 0; index < rowCount && !capacityHint.includes('本页约可容纳'); index += 1) {
      await editorSession.evaluate(
        `document.querySelector('[data-photo-index="${index}"]').querySelector('[data-smoke="photo-pick"]').click()`
      )
      await new Promise((resolve) => setTimeout(resolve, 400))
      capacityHint = await editorSession.evaluate(
        `document.querySelector('[data-smoke="desc-capacity"]')?.textContent ?? ''`
      )
    }
    record('描述面板按所在页给出容量提示（T5-CAPACITY）', capacityHint.includes('本页约可容纳'), capacityHint)

    // FR-PROJ-06 / FR-PHOTO-05：项目名与重点标记都经唯一写入口落盘
    await editorSession.evaluate(`(() => {
      const input = document.querySelector('[data-smoke="project-name-input"]')
      input.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '预览项目改名')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await sleep(200)
    await editorSession.evaluate(`document.querySelector('[data-smoke="project-name-input"]').blur()`)
    await waitForSaved(editorSession)
    const renamedDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const renamedHeader = await editorSession.evaluate(
      `document.querySelector('[data-smoke="project-name"]')?.textContent ?? ''`
    )
    record(
      '项目名经项目面板写进项目文件并更新顶栏（FR-PROJ-06）',
      renamedDisk.meta.name === '预览项目改名' && renamedHeader === '预览项目改名',
      `${renamedDisk.meta.name} · ${renamedHeader}`
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="photo-star"]').click()`)
    await waitForSaved(editorSession)
    const starredDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const starredPressed = await editorSession.evaluate(
      `document.querySelector('[data-smoke="photo-star"]').getAttribute('aria-pressed')`
    )
    record(
      '重点标记写入项目文件并反映在行内按钮（FR-PHOTO-05）',
      starredDisk.photos[0]?.starred === true && starredPressed === 'true',
      String(starredDisk.photos[0]?.starred)
    )

    // 版式示意按草稿模板与尺寸派生（FR-LAYOUT-01）
    const schemeCount = await waitFor(
      '页面设置展示版式示意',
      async () => {
        const count = await editorSession.evaluate(`document.querySelectorAll('[data-smoke="pattern-scheme"]').length`)
        return count >= 2 ? count : null
      },
      8000
    )
    record('页面设置按所选模板与尺寸展示版式示意（FR-LAYOUT-01）', schemeCount >= 2, `${schemeCount} 个版式`)

    const detailText = await editorSession.evaluate(
      `document.querySelector('[data-smoke="photo-detail"]')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    )
    record(
      '照片详情展示所选照片的尺寸、时间与哈希（FR-PHOTO-04）',
      detailText.includes('显示尺寸') && detailText.includes('拍摄时间') && detailText.includes('哈希') && detailText.includes('GPS'),
      detailText.slice(0, 120)
    )

    // 版式夹具给出确定的页序列（六个版式各一页），预览断言不依赖自动排版的具体打分
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    const disk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    disk.pages = fixturePages(photoIds)
    await writeFile(path.join(projectRoot, 'project.json'), JSON.stringify(disk, null, 2), 'utf8')
    await callInEditor(editorSession, 'project:open', { root: projectRoot })

    const firstPage = await waitFor(
      '预览渲染出第一页且图片就绪',
      async () => {
        const value = await editorSession.evaluate(`(() => {
          const scaler = document.querySelector('[data-smoke="preview-page"]')
          if (scaler === null) return null
          const page = scaler.querySelector('.pz-page')
          const images = [...(page?.querySelectorAll('img') ?? [])]
          return {
            counter: document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? '',
            widthPx: page === null ? 0 : parseFloat(getComputedStyle(page).width),
            images: images.length,
            loaded: images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0),
            previewOnly: images.every((img) => img.src.includes('/derived/preview/')),
            slots: scaler.querySelectorAll('[data-smoke^="preview-slot-"]').length
          }
        })()`)
        return value && value.loaded && value.counter.includes('/ 6') ? value : null
      },
      25000
    )
    // mm → px 的唯一换算（96dpi）：预览缩放不能改写版面几何（§4.1）
    const MM = 96 / 25.4
    record(
      '预览按文档渲染 6 页，页宽 210mm，取图走预览档',
      Math.abs(firstPage.widthPx - 210 * MM) < 0.6 && firstPage.previewOnly && firstPage.slots === 1,
      `${firstPage.counter} · ${firstPage.widthPx.toFixed(1)}px · ${firstPage.images} 张`
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-next"]').click()`)
    await waitFor(
      '翻到第 2 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes(
          '第 2 / 6 页'
        )
          ? true
          : null),
      8000
    )
    await editorSession.evaluate(`(() => {
      const input = document.querySelector('[data-smoke="preview-jump"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '5')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('[data-smoke="preview-jump-go"]').click()
      return true
    })()`)
    const jumped = await waitFor(
      '跳到第 5 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes(
          '第 5 / 6 页'
        )
          ? true
          : null),
      8000
    )
    record('上一页/下一页与跳页把预览移到目标页', jumped === true)

    // T12：预览翻页与缩放快捷键（←/→、Ctrl+ +/-）直接作用在预览状态上
    const beforeHotkeyPage = await editorSession.evaluate(
      `document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`
    )
    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))`
    )
    const steppedForward = await waitFor(
      '→ 翻到下一页',
      async () => {
        const text = await editorSession.evaluate(
          `document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`
        )
        return text !== beforeHotkeyPage ? text : null
      },
      8000
    )
    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))`
    )
    const steppedBack = await waitFor(
      '← 回到上一页',
      async () => {
        const text = await editorSession.evaluate(
          `document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`
        )
        return text === beforeHotkeyPage ? text : null
      },
      8000
    )
    record('←/→ 翻页与按钮同一套状态', steppedForward !== beforeHotkeyPage && steppedBack === beforeHotkeyPage, `${beforeHotkeyPage} → ${steppedForward}`)

    const zoomBeforeHotkey = await editorSession.evaluate(
      `document.querySelector('[data-smoke="preview-zoom"]')?.textContent ?? ''`
    )
    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    const zoomIn = await waitFor(
      'Ctrl+= 放大预览',
      async () => {
        const text = await editorSession.evaluate(
          `document.querySelector('[data-smoke="preview-zoom"]')?.textContent ?? ''`
        )
        return text !== zoomBeforeHotkey ? text : null
      },
      8000
    )
    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    const zoomOut = await waitFor(
      'Ctrl+- 缩小预览',
      async () => {
        const text = await editorSession.evaluate(
          `document.querySelector('[data-smoke="preview-zoom"]')?.textContent ?? ''`
        )
        return text === zoomBeforeHotkey ? text : null
      },
      8000
    )
    record('Ctrl+ +/- 只改预览缩放并回到原比例', zoomIn !== zoomBeforeHotkey && zoomOut === zoomBeforeHotkey, `${zoomBeforeHotkey} → ${zoomIn} → ${zoomOut}`)

    await editorSession.evaluate(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true, cancelable: true }))`
    )
    const exportByHotkey = await waitFor(
      'Ctrl+E 打开导出对话框',
      async () =>
        (await editorSession.evaluate(`document.querySelector('dialog[data-smoke="export-dialog"][open]') !== null`))
          ? true
          : null,
      8000
    )
    await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="export-close"]').click()`)
    await waitFor(
      '导出对话框关闭',
      async () =>
        (await editorSession.evaluate(`document.querySelector('dialog[data-smoke="export-dialog"][open]') === null`))
          ? true
          : null,
      8000
    )
    record('Ctrl+E 与顶栏按钮打开同一个导出对话框', exportByHotkey === true)

    const beforeZoom = await editorSession.evaluate(`(() => {
      const scaler = document.querySelector('[data-smoke="preview-page"]')
      return {
        scalerWidth: scaler?.getBoundingClientRect().width ?? 0,
        pageWidth: parseFloat(getComputedStyle(scaler.querySelector('.pz-page')).width)
      }
    })()`)
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-zoom-in"]').click()`)
    await sleep(120)
    const afterZoom = await editorSession.evaluate(`(() => {
      const scaler = document.querySelector('[data-smoke="preview-page"]')
      return {
        scalerWidth: scaler?.getBoundingClientRect().width ?? 0,
        pageWidth: parseFloat(getComputedStyle(scaler.querySelector('.pz-page')).width)
      }
    })()`)
    record(
      '放大只改预览比例，版面宽度仍按 mm 不变',
      afterZoom.scalerWidth > beforeZoom.scalerWidth + 1 &&
        Math.abs(afterZoom.pageWidth - beforeZoom.pageWidth) < 0.01,
      `${beforeZoom.scalerWidth.toFixed(1)} → ${afterZoom.scalerWidth.toFixed(1)}px`
    )

    // 回到第 2 页（一对双图版式）：选中槽位、拖动裁切手柄
    await editorSession.evaluate(`(() => {
      const input = document.querySelector('[data-smoke="preview-jump"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, '2')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('[data-smoke="preview-jump-go"]').click()
      return true
    })()`)
    await waitFor(
      '回到第 2 页',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-counter"]')?.textContent ?? ''`)).includes(
          '第 2 / 6 页'
        )
          ? true
          : null),
      8000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-slot-0"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)
    const handleShown = await waitFor(
      '选中槽位后显示裁切手柄',
      async () => ((await editorSession.evaluate(`document.querySelector('[data-smoke="preview-focus-handle"]') !== null`)) ? true : null),
      8000
    )
    const dragged = await editorSession.evaluate(`(() => {
      const handle = document.querySelector('[data-smoke="preview-focus-handle"]')
      if (handle === null) return false
      const box = handle.parentElement.getBoundingClientRect()
      window.__pzFocusBox = box
      handle.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType: 'mouse',
        button: 0, buttons: 1, clientX: box.left + box.width * 0.5, clientY: box.top + box.height * 0.5
      }))
      return true
    })()`)
    await sleep(150)
    await editorSession.evaluate(`(() => {
      const box = window.__pzFocusBox
      const at = (x, y) => ({ clientX: box.left + box.width * x, clientY: box.top + box.height * y })
      window.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerId: 7, isPrimary: true, pointerType: 'mouse', buttons: 1, ...at(0.25, 0.75)
      }))
      window.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, pointerId: 7, isPrimary: true, pointerType: 'mouse', button: 0, buttons: 0, ...at(0.25, 0.75)
      }))
      return true
    })()`)
    await waitForSaved(editorSession)
    const focused = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).pages[1].slots[0].focus
    record(
      '拖动裁切手柄把视点写进项目文件（0–1 归一化）',
      handleShown === true && dragged === true && Math.abs(focused.x - 0.25) < 0.05 && Math.abs(focused.y - 0.75) < 0.05,
      JSON.stringify(focused)
    )

    // 第 2 页是「上下双图」，换成同槽位数的「并排竖图 · 长文在下」
    const switched = await editorSession.evaluate(`(() => {
      const select = document.querySelector('[data-smoke="preview-switch-pattern"]')
      if (select === null) return false
      const option = [...select.options].find((item) => item.value === 'tall-pair')
      if (option === undefined) return false
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
      setter.call(select, 'tall-pair')
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
    const switchNotice = await waitFor(
      '换版式后给出结果',
      async () => {
        const text = await editorSession.evaluate(`document.querySelector('[data-smoke="preview-notice"]')?.textContent ?? ''`)
        return text.includes('已换成') ? text : null
      },
      8000
    )
    await waitForSaved(editorSession)
    const switchedDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record(
      '选中页换版式经命令入口落盘，改动即锁定',
      switched === true &&
        switchNotice.includes('已锁定') &&
        switchedDisk.pages.some((page) => page.patternId === 'tall-pair' && page.locked === true),
      switchNotice
    )

    // FR-LAYOUT-05：页序调整与删除页都经唯一写入口，可 Ctrl+Z 撤销
    const manageBefore = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).pages.map(
      (page) => page.id
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-down"]').click()`)
    const manageMoved = await waitFor(
      '页序调整写进项目文件',
      async () => {
        const ids = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).pages.map(
          (page) => page.id
        )
        return ids[2] === manageBefore[1] ? ids : null
      },
      8000
    )
    record(
      '下移本页把页序写进项目文件（FR-LAYOUT-05）',
      manageMoved[2] === manageBefore[1] && manageMoved[1] === manageBefore[2],
      `${manageMoved.slice(0, 3).join(' / ')}`
    )

    await editorSession.evaluate(`document.querySelector('[data-smoke="preview-page-delete"]').click()`)
    await waitFor(
      '删除页的确认框出现',
      async () =>
        ((await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]') !== null`))
          ? true
          : null),
      8000
    )
    await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]').click()`)
    const afterDelete = await waitFor(
      '删除本页后页数减少',
      async () => {
        const pages = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).pages
        return pages.length === 5 ? pages : null
      },
      8000
    )
    record('删除本页后页数减少，照片仍留在项目里', afterDelete.length === 5, `${afterDelete.length} 页`)

    // 确认框彻底关闭后再发撤销键，避免按键被"模态对话框打开"的规则挡掉
    await waitFor(
      '删除确认框关闭',
      async () => ((await editorSession.evaluate(`document.querySelector('dialog[open]') === null`)) ? true : null),
      5000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="undo"]').click()`)
    await waitFor(
      '撤销删除后页数恢复',
      async () => {
        const pages = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).pages
        return pages.length === 6 ? pages : null
      },
      15000
    )
    await editorSession.evaluate(`document.querySelector('[data-smoke="undo"]').click()`)
    let restored = null
    try {
      restored = await waitFor(
        '撤销页序调整后页序还原',
        async () => {
          const pages = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).pages
          return pages.length === 6 && pages[1].id === manageBefore[1] ? pages : null
        },
        10000
      )
    } catch {
      restored = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8')).pages
    }
    record(
      '删除页与页序调整都能用 Ctrl+Z 撤销',
      restored.length === 6 && restored[1].id === manageBefore[1],
      `before=${manageBefore.slice(0, 3).join(',')} after=${restored.slice(0, 3).map((page) => page.id).join(',')}`
    )

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
  } finally {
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
 * 摘要、画质、含封面全部从文档派生并经命令入口落盘；真实导出走离屏窗口分批 `printToPDF`，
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
    const photoIds = imported.photos.map((photo) => photo.id)
    await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos: imported.photos }
    })
    await callInEditor(editorSession, 'project:close', { root: projectRoot })

    const disk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    disk.photos = disk.photos.map((photo, index) => ({ ...photo, description: sampleDescription(index) }))
    disk.pages = fixturePages(photoIds)
    await writeFile(path.join(projectRoot, 'project.json'), JSON.stringify(disk, null, 2), 'utf8')
    await callInEditor(editorSession, 'project:open', { root: projectRoot })

    await waitFor(
      '预览渲染 6 页并补齐预览档',
      async () => {
        const value = await editorSession.evaluate(`(() => {
          const scaler = document.querySelector('[data-smoke="preview-page"]')
          const page = scaler?.querySelector('.pz-page')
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
        return value.pages === '6' && value.path.endsWith('.pdf') ? value : null
      },
      15000
    )
    record(
      '导出摘要从文档派生：6 页、默认 300DPI、输出到项目 export/',
      summary.pages === '6' &&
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

    const coverOff = await editorSession.evaluate(
      `(() => { const box = document.querySelector('[data-smoke="export-include-cover"]'); if (box === null) return null; box.click(); return box.checked })()`
    )
    const fivePages = await waitFor(
      '取消勾选封面后摘要变为 5 页',
      async () => {
        const value = await editorSession.evaluate(`document.querySelector('[data-smoke="export-pages"]')?.textContent ?? ''`)
        return value === '5' ? value : null
      },
      8000
    )
    await waitForSaved(editorSession)
    const coverOffDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    await editorSession.evaluate(`document.querySelector('[data-smoke="export-include-cover"]').click()`)
    await waitFor(
      '重新勾选封面后摘要回到 6 页',
      async () => {
        const value = await editorSession.evaluate(`document.querySelector('[data-smoke="export-pages"]')?.textContent ?? ''`)
        return value === '6' ? value : null
      },
      8000
    )
    await waitForSaved(editorSession)
    record(
      '含封面开关经命令入口落盘，页数摘要随之变化',
      coverOff === false && fivePages === '5' && coverOffDisk.export.includeCover === false,
      `勾选后 ${summary.pages} 页 / 取消后 ${fivePages} 页`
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
      pdf.getPageCount() === 6 && contentSizes.every((size) => size > 0),
      `${pdf.getPageCount()} 页 · 内容流 ${contentSizes.join('/')} 字节`
    )
    record(
      '导出结果自检通过：字体全部嵌入、字节落盘',
      result.text.includes('已导出 6 页') && result.text.includes('均已嵌入') && pdfBytes.byteLength > 0,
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

    // 像素对比：两边都取预览档、都渲染同一份 `shared/magazine` 版面，只差窗口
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
          '第 1 / 6 页'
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

    await editorSession.evaluate(`document.querySelector('[data-smoke="open-print"]').click()`)
    const target = await waitFor('打印窗口出现', async () => await printTarget(), 20000)
    printSession = await connect(target.webSocketDebuggerUrl)
    await waitFor(
      '打印窗口渲染 6 页且图片就绪',
      async () => {
        const value = await printSession.evaluate(`(() => {
          const pages = document.querySelectorAll('.pz-page')
          const images = [...document.images]
          return {
            pages: pages.length,
            loaded: images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0)
          }
        })()`)
        return value.pages === 6 && value.loaded ? value : null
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
    await editorSession.evaluate(`document.querySelector('[data-smoke="close-print"]').click()`)
    await waitFor('打印窗口关闭', async () => ((await printTarget()) === undefined ? true : null), 10000)

    // 取消：把页数扩到多批，删掉打印档强制重新派生，确保能落在"进行中"取消
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
    const expanded = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    const basePages = fixturePages(photoIds)
    expanded.pages = Array.from({ length: 6 }, (_, cycle) =>
      basePages.map((page) => ({ ...page, id: randomUUID(), locked: cycle === 0 ? page.locked : false }))
    ).flat()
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
      async () => ((await editorSession.evaluate(`document.querySelector('[data-smoke="confirm-ok"]') !== null`)) ? true : null)
    )
    await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]').click()`)
    const clearedText = await waitFor(
      '缓存清理完成',
      async () => {
        const text = await editorSession.evaluate(
          `document.querySelector('[data-smoke="settings-notice"]')?.textContent ?? ''`
        )
        return text.includes('已清理') ? text : null
      },
      10000
    )
    record('清理缓存给出扣减结果并触发重建', clearedText.includes('已清理'), clearedText)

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
          (await editorSession.evaluate(`document.querySelector('[data-smoke="confirm-ok"]') !== null`)) ? true : null
      )
      await editorSession.evaluate(`document.querySelector('dialog[open] [data-smoke="confirm-ok"]').click()`)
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

  const infoShown = await waitFor('IPC 应用信息上屏', async () =>
    (await editorSession.evaluate(
      `document?.body ? (document.querySelector('[data-smoke="app-info"]')?.textContent ?? '').includes('运行环境') : false`
    ))
      ? true
      : null
  )
  record('主进程 → 渲染进程的 IPC 往返', infoShown === true)

  const verdicts = await waitFor('pzfile 三个探针均有结论', async () => {
    const map = await editorSession.evaluate(
      `document ? Object.fromEntries([...document.querySelectorAll('[data-smoke-result]')].map((el) => [el.dataset.smokeVerdict, el.dataset.smokeResult])) : {}`
    )
    const values = Object.values(map)
    return values.length === 3 && values.every((value) => value === 'pass' || value === 'fail') ? map : null
  })
  record('pzfile 读取授权根内的文件', verdicts.ok === 'pass', `ok=${verdicts.ok}`)
  record('pzfile 拒绝越出授权根（编码 ..）', verdicts.traversal === 'pass', `traversal=${verdicts.traversal}`)
  record('pzfile 不存在的文件不放行', verdicts.missing === 'pass', `missing=${verdicts.missing}`)

  await runImportChecks(editorSession)
  await runOrderChecks(editorSession)
  await runHistoryChecks(editorSession)
  await runDescriptionChecks(editorSession)
  await runLayoutChecks(editorSession)
  await runPreviewChecks(editorSession)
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
