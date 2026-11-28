import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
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

    const saved = await callInEditor(editorSession, 'project:save', {
      root: projectRoot,
      document: { ...opened.project.document, photos }
    })
    const onDisk = JSON.parse(await readFile(path.join(projectRoot, 'project.json'), 'utf8'))
    record('导入结果可写入文档契约并原子落盘', saved.kind === 'saved' && onDisk.photos.length === 2, saved.kind ?? saved.failure ?? '')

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

/** 列表当前的顺序：从上到下读行的 `data-photo-name`，只看虚拟滚动渲染出来的那几行 */
async function domOrder(editorSession) {
  return editorSession.evaluate(
    `[...document.querySelectorAll('[data-photo-index]')].sort((a, b) => a.dataset.photoIndex - b.dataset.photoIndex).map((el) => el.dataset.photoName)`
  )
}

/** 等列表把顺序画出来并且落盘完成：顺序验收必须同时满足"界面看得见"和"磁盘存得住" */
async function waitForOrder(editorSession, expected) {
  return waitFor(
    `列表顺序变成 ${expected.join(' → ')}`,
    async () => ((await domOrder(editorSession)).join('\n') === expected.join('\n') ? true : null),
    12000
  )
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

    const sortedAsc = [importedNames[2], importedNames[0], importedNames[1]]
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
      '自动排序先确认"会覆盖手动顺序"，并如实说明无时间与不可撤销',
      dialogText.includes('覆盖') && dialogText.includes('读不出拍摄时间') && dialogText.includes('无法退回'),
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
      document: { ...opened.project.document, photos: imported.photos }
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

    await callInEditor(editorSession, 'print-window:close')
    await callInEditor(editorSession, 'project:close', { root: projectRoot })
  } finally {
    printSession?.close()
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
      '自动排版确认框说清页数并说明不可退回',
      previewDialog.includes('将按当前顺序排成') && previewDialog.includes('无法退回'),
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

    await callInEditor(editorSession, 'project:close', { root: projectRoot })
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
  await runDescriptionChecks(editorSession)
  await runLayoutChecks(editorSession)
  await runPreviewChecks(editorSession)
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
