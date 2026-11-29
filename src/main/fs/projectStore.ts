import { access, mkdir, open, readFile, rename, rm, stat, statfs } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { z, type ZodError } from 'zod'
import { PROJECT_CREATE, PROJECT_DIRS, PROJECT_FILES, PROJECT_NAME_MAX_LENGTH } from '@shared/domain/constants'
import { createEmptyDocument } from '@shared/domain/project/defaults'
import { validateProject, type Issue, type PatternLookup, type PatternLookupForTemplate } from '@shared/domain/project/invariants'
import { migrateProject, projectMigrations } from '@shared/domain/project/migrate'
import {
  forwardCompatibleDocumentSchema,
  layoutSchema,
  projectDocumentSchema,
  projectNameSchema,
  type FutureProjectDocument,
  type ProjectDocument
} from '@shared/domain/project/schema'
import { userReason } from '@shared/domain/userError'
import { sanitizeNameSegment } from '@shared/fs/relativePath'
import { recordDiagnostic } from '../diagnostics'
import { trashOrphanPhotos } from './projectDelete'
import { ensureProjectSkeleton, sweepProjectScratch } from './projectLayout'
import {
  acquireProjectLock,
  releaseProjectLock,
  startProjectLockHeartbeat,
  type ProjectLock
} from './projectLock'
import { isWithinRoot, projectPath, resolveInRoot, rootKey } from './projectPath'
import type { CreateProjectOutcome, OpenedProject, OpenOutcome, SaveOutcome } from '@shared/ipc/contract'

/**
 * `project.json` 的唯一读写入口（AGENTS.md §5.4）：
 * 原子写（tmp + fsync + rename）、`.bak` 只承接上一次**成功写入**的内容、
 * 写盘串行队列、抢锁失败降级只读、外部改动检测。
 *
 * 对外形状（打开结果、保存结果）由 IPC 契约定义，这里只实现它 ——
 * 主进程实现与渲染进程调用不可能各自长成不一样的样子（AGENTS.md §3.4）。
 */

export type { OpenedProject, OpenOutcome, SaveOutcome }

interface Session {
  root: string
  lock: ProjectLock | null
  stopHeartbeat: (() => void) | null
  readOnlyReason: string | null
  diskMtimeMs: number
  /** 磁盘上主文件的身份：`damaged` 表示是回退备份时留下的损坏文本，下次保存先另存供诊断 */
  diskState: 'valid' | 'damaged'
  /** 上一次成功写入的文档：照片改名的差集由它与新文档算出（总体设计稿 §7） */
  lastSaved: ProjectDocument
  queue: Promise<unknown>
}

const sessions = new Map<string, Session>()

const zodIssues = (error: ZodError): Issue[] =>
  error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }))

type Interpretation =
  | { kind: 'loaded'; document: ProjectDocument; fixes: Issue[]; warnings: Issue[] }
  /** 文件版本高于应用：内容按宽松形状读取供只读展示，类型上就与"可保存的文档"区分开 */
  | { kind: 'newer'; version: number; document: FutureProjectDocument }
  | { kind: 'rejected'; errors: Issue[] }

/**
 * 只为取出 `layout.templateId`：版式声明按模板分别取（D-08）。
 * 取不到就交空串，让所有 patternId 都按"未知版式"处理（I-08 只告警、不猜槽位数）——
 * 文档本身的形状问题由 `validateProject` 统一报告，这里不复制一份校验。
 */
const layoutProbe = z.object({ layout: layoutSchema })

function templateIdOf(document: unknown): string {
  const probed = layoutProbe.safeParse(document)
  return probed.success ? probed.data.layout.templateId : ''
}

/** 单个来源文本的判读：迁移 → 形状 → 不变式 */
function interpret(rawText: string, lookupForTemplate: PatternLookupForTemplate): Interpretation {
  let json: unknown
  try {
    json = JSON.parse(rawText)
  } catch (error) {
    return { kind: 'rejected', errors: [{ path: '', message: `内容不是合法 JSON：${(error as Error).message}` }] }
  }

  const migration = migrateProject(json, projectMigrations)
  if (migration.kind === 'invalid') {
    return { kind: 'rejected', errors: [{ path: 'schemaVersion', message: migration.message }] }
  }
  if (migration.kind === 'unsupported-version') {
    return {
      kind: 'rejected',
      errors: [
        {
          path: 'schemaVersion',
          message: `项目文件版本 v${migration.version} 过旧，当前应用不支持其迁移链（AGENTS.md §5.7）`
        }
      ]
    }
  }
  if (migration.kind === 'newer-version') {
    const forward = forwardCompatibleDocumentSchema.safeParse(migration.document)
    if (!forward.success) {
      return {
        kind: 'rejected',
        errors: [
          {
            path: 'schemaVersion',
            message: `项目文件版本 v${migration.version} 高于当前应用且结构无法读取，请升级应用后再打开`
          },
          ...zodIssues(forward.error)
        ]
      }
    }
    return { kind: 'newer', version: migration.version, document: forward.data }
  }

  const lookupPattern: PatternLookup = lookupForTemplate(templateIdOf(migration.document))
  const report = validateProject(migration.document, lookupPattern)
  if (report.status === 'invalid' || report.document === null) {
    return { kind: 'rejected', errors: report.errors }
  }
  return {
    kind: 'loaded',
    document: report.document,
    fixes: [...(migration.kind === 'migrated' ? migration.steps : []), ...report.fixes],
    warnings: report.warnings
  }
}

async function readTextOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

type DiskRead =
  | (Extract<Interpretation, { kind: 'loaded' }> & { diskMtimeMs: number; diskState: Session['diskState'] })
  | Extract<Interpretation, { kind: 'newer' }>
  | Extract<OpenOutcome, { kind: 'corrupt' }>

/** 主文件判读失败时回退备份。打开过程只读不写，损坏文本留到下次保存再另存 */
async function readFromDisk(root: string, lookupForTemplate: PatternLookupForTemplate): Promise<DiskRead> {
  const dataFile = projectPath(root, PROJECT_FILES.data)
  const backupFile = projectPath(root, PROJECT_FILES.backup)

  const primaryText = await readTextOrNull(dataFile)
  if (primaryText === null) {
    return { kind: 'corrupt', errors: [{ path: '', message: `${PROJECT_FILES.data} 无法读取` }], inspected: [dataFile] }
  }
  const dataMtimeMs = (await stat(dataFile).catch(() => null))?.mtimeMs ?? 0
  const primary = interpret(primaryText, lookupForTemplate)
  if (primary.kind === 'newer') return primary
  if (primary.kind === 'loaded') {
    return { ...primary, diskMtimeMs: dataMtimeMs, diskState: 'valid' }
  }

  const backupText = await readTextOrNull(backupFile)
  if (backupText === null) {
    return { kind: 'corrupt', errors: primary.errors, inspected: [dataFile] }
  }
  const fromBackup = interpret(backupText, lookupForTemplate)
  if (fromBackup.kind === 'newer') return fromBackup
  if (fromBackup.kind !== 'loaded') {
    return { kind: 'corrupt', errors: fromBackup.errors, inspected: [dataFile, backupFile] }
  }

  return {
    ...fromBackup,
    warnings: [
      {
        path: PROJECT_FILES.data,
        message: `${PROJECT_FILES.data} 已损坏，已改用 ${PROJECT_FILES.backup} 的内容；下次保存会把损坏文本另存为 ${PROJECT_FILES.damaged} 供诊断，备份不会被损坏内容覆盖`
      },
      ...fromBackup.warnings
    ],
    diskMtimeMs: dataMtimeMs,
    diskState: 'damaged'
  }
}

export async function openProject(root: string, lookupForTemplate: PatternLookupForTemplate): Promise<OpenOutcome> {
  const key = rootKey(root)
  if (sessions.has(key)) return { kind: 'already-open' }

  const dataFile = projectPath(root, PROJECT_FILES.data)
  if ((await stat(dataFile).catch(() => null)) === null) return { kind: 'not-a-project' }

  const lock = await acquireProjectLock(root)
  const read = await readFromDisk(root, lookupForTemplate)
  if (read.kind === 'corrupt') {
    if (lock.kind === 'acquired') await releaseProjectLock(lock.lock)
    return read
  }
  if (read.kind === 'newer') {
    // 只读展示不占锁：更高版本的应用应能照常编辑它
    if (lock.kind === 'acquired') await releaseProjectLock(lock.lock)
    return { kind: 'newer-version', root, version: read.version, document: read.document }
  }

  if (lock.kind === 'acquired') {
    // 半成品只有在确认没有别的实例持有项目时才清理：另一个实例可能正在往 `.tmp/<uuid>/`
    // 写导入中的照片，没拿到锁的一方删它的数据就是数据损坏（D-12）
    await sweepProjectScratch(root)
    // 缓存目录用户可以随时删掉，打开时补齐，后续模块据此假定它们存在（AGENTS.md §5.5）
    await ensureProjectSkeleton(root)
  }

  const session: Session = {
    root,
    lock: lock.kind === 'acquired' ? lock.lock : null,
    stopHeartbeat: null,
    readOnlyReason:
      lock.kind === 'busy'
        ? `该项目已在别处打开（${lock.owner.machine} / PID ${lock.owner.pid}），已只读打开`
        : null,
    diskMtimeMs: read.diskMtimeMs,
    diskState: read.diskState,
    lastSaved: read.document,
    queue: Promise.resolve()
  }
  if (session.lock !== null) {
    session.stopHeartbeat = startProjectLockHeartbeat(session.lock, () => {
      session.readOnlyReason = '项目锁已被其他进程接管，本窗口转为只读'
    })
  }
  sessions.set(key, session)

  const missingPhotoIds = await findMissingPhotos(root, read.document)
  return {
    kind: 'opened',
    project: {
      root,
      document: read.document,
      fixes: read.fixes,
      warnings: [
        ...read.warnings,
        ...missingPhotoIds.map(
          (id): Issue => ({ path: `${PROJECT_DIRS.photos}.${id}`, message: '原图文件缺失，已从排版临时摘除（I-06）' })
        )
      ],
      missingPhotoIds,
      readOnlyReason: session.readOnlyReason
    }
  }
}

/** I-06 需要文件系统，因此由存储层执行而不是共享层的不变式校验 */
async function findMissingPhotos(root: string, document: ProjectDocument): Promise<string[]> {
  const missing: string[] = []
  await Promise.all(
    document.photos.map(async (photo) => {
      // 落盘名字来自 `project.json`，必须经边界解析；解析不出来的按缺失处理（AGENTS.md §5.3）
      const target = resolveInRoot(root, `${PROJECT_DIRS.photos}/${photo.fileName}`)
      if (target === null || (await access(target).then(() => true, () => false)) === false) {
        missing.push(photo.id)
      }
    })
  )
  return missing
}

/** 串行写队列：同一项目的写盘永不交错（AGENTS.md §5.4） */
function enqueue<T>(session: Session, task: () => Promise<T>): Promise<T> {
  const run = session.queue.then(task, task)
  session.queue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

export type WriteAccess = { kind: 'granted'; root: string } | { kind: 'denied'; reason: string }

/**
 * 写入资格判定：任何要往项目里写字节的流程（导入、导出）都必须先过这一关 ——
 * 没打开或处于只读降级时一律拒绝，禁止"再试一次就写"（AGENTS.md §3.6、总体设计稿 D-12）。
 * 通过时给出会话登记的项目根：同一目录的不同写法共用一份会话，路径也必须只有一种拼法。
 */
export function requireWriteAccess(root: string): WriteAccess {
  const session = sessions.get(rootKey(root))
  if (session === undefined) return { kind: 'denied', reason: '项目尚未打开，请先选择项目文件夹' }
  if (session.readOnlyReason !== null) return { kind: 'denied', reason: session.readOnlyReason }
  return { kind: 'granted', root: session.root }
}

/** 已经打开的项目根（只读会话也算）：缓存统计等只读操作据此拒绝任意路径 */
export function lookupProjectRoot(root: string): string | null {
  return sessions.get(rootKey(root))?.root ?? null
}

/** 本窗口是否正持有这个项目的会话：删除项目前必须为 false */
export function isProjectOpen(root: string): boolean {
  return sessions.has(rootKey(root))
}

/** 项目文件的唯一写入口，其他模块不得自行写 `project.json`（AGENTS.md §5.4） */
export async function saveProject(root: string, document: ProjectDocument): Promise<SaveOutcome> {  const session = sessions.get(rootKey(root))
  if (session === undefined) return { kind: 'not-open' }
  if (session.readOnlyReason !== null) return { kind: 'refused', reason: session.readOnlyReason }

  const validated = projectDocumentSchema.safeParse(document)
  if (!validated.success) return { kind: 'rejected', errors: zodIssues(validated.error) }

  const wanted = validated.data
  return enqueue(session, async () => {
    const dataFile = projectPath(session.root, PROJECT_FILES.data)
    const stagingFile = projectPath(session.root, PROJECT_FILES.staging)

    const current = await stat(dataFile).catch(() => null)
    if ((current?.mtimeMs ?? 0) !== session.diskMtimeMs) {
      return { kind: 'conflict', diskMtimeMs: current?.mtimeMs ?? 0 }
    }

    // "最后保存时间"由写盘这一处唯一决定，避免界面与磁盘各存一份真相
    const persisted: ProjectDocument = {
      ...wanted,
      meta: { ...wanted.meta, updatedAt: new Date().toISOString() }
    }

    // 照片改名先落盘再写 JSON：文件的真名由文档决定，撤销只是把文档换回旧快照，
    // 下一次保存自然把文件改回去（总体设计稿 §7）
    const renameFailure = await applyPhotoRenames(session.root, session.lastSaved, persisted)
    if (renameFailure !== null) return { kind: 'refused', reason: renameFailure }

    const currentText = await readTextOrNull(dataFile)

    await writeAndSync(stagingFile, JSON.stringify(persisted, null, 2))
    // 损坏文本进诊断文件，只有成功写入过的内容才配成为新的备份
    if (currentText !== null && session.diskState === 'damaged') {
      await writeAndSync(projectPath(session.root, PROJECT_FILES.damaged), currentText)
    } else if (currentText !== null) {
      await writeAndSync(projectPath(session.root, PROJECT_FILES.backup), currentText)
    }
    await rename(stagingFile, dataFile)

    session.diskState = 'valid'
    session.diskMtimeMs = (await stat(dataFile).catch(() => null))?.mtimeMs ?? 0
    session.lastSaved = persisted
    return { kind: 'saved', document: persisted }
  })
}

/**
 * 把 `photos/` 改名成新文档要求的样子（FR-PHOTO-04 的文件名）。
 *
 * 只处理"同一张照片（id 相同）换了名字"：其余新增、移除都不在这里动 —— 新增由导入写盘，
 * 移除由关闭项目时的孤儿回收处理（AGENTS.md §5.6）。
 *
 * 不做临时名中转：中转期间崩溃会把原图留在临时名下，而打开项目会清理暂存区，等于丢图。
 * 顺序改名最坏情况是"改了一半"，因此失败时把已改的改回去，让磁盘停在上一份文档对应的状态。
 * 要交换两张照片的名字，分两步改即可 —— 目标名被占用时这里会明确拒绝，不覆盖任何文件。
 */
async function applyPhotoRenames(
  root: string,
  previous: ProjectDocument,
  next: ProjectDocument
): Promise<string | null> {
  const before = new Map(previous.photos.map((photo) => [photo.id, photo.fileName]))
  const plan = next.photos.flatMap((photo) => {
    const from = before.get(photo.id)
    return from === undefined || from === photo.fileName ? [] : [{ from, to: photo.fileName }]
  })
  if (plan.length === 0) return null

  const storedPath = (fileName: string): string | null =>
    resolveInRoot(root, `${PROJECT_DIRS.photos}/${fileName}`)

  const done: { from: string; to: string }[] = []
  const rollback = async (): Promise<void> => {
    for (const step of done.reverse()) {
      const source = storedPath(step.to)
      const target = storedPath(step.from)
      if (source === null || target === null) continue
      await rename(source, target).catch(() => undefined)
    }
  }

  for (const step of plan) {
    const source = storedPath(step.from)
    const target = storedPath(step.to)
    if (source === null || target === null) {
      await rollback()
      return `文件名不合法：${step.to}`
    }
    // 只换大小写时目标"存在"指的就是源文件自己，不能当占用
    const caseOnly = step.from.toLowerCase() === step.to.toLowerCase()

    if (!(await pathExists(source))) {
      // 上一次写到一半（文件已改名、JSON 没写成）：这次直接接着往下走
      if (!caseOnly && (await pathExists(target))) {
        done.push(step)
        continue
      }
      await rollback()
      return `原图「${step.from}」不在 photos/ 里，无法改名`
    }
    if (!caseOnly && (await pathExists(target))) {
      await rollback()
      return `photos/ 里已经有「${step.to}」，无法改名`
    }
    try {
      await rename(source, target)
    } catch (error) {
      await rollback()
      return `无法把「${step.from}」改名为「${step.to}」：${userReason(error)}`
    }
    done.push(step)
  }
  return null
}

async function writeAndSync(file: string, text: string): Promise<void> {
  const handle = await open(file, 'w')
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** 关闭项目：排干写队列后回收已移除照片的文件，再释放锁；锁被别人接管时不动别人的文件 */
export async function closeProject(root: string): Promise<void> {
  const key = rootKey(root)
  const session = sessions.get(key)
  if (session === undefined) return
  await session.queue.catch(() => undefined)
  // 文档此时已是最新落盘版本：photos/ 里没有引用的名字才算真正的"已移除"（FR-PHOTO-03）。
  // 只读会话绝不回收：文件归另一个持有锁的实例管，删它的数据就是数据损坏（D-12）。
  if (session.readOnlyReason === null) {
    const sweep = await trashOrphanPhotos(session.root).catch(() => null)
    if (sweep !== null && sweep.trashed + sweep.failed > 0) {
      recordDiagnostic('info', '回收已移除照片的文件', { files: sweep.trashed, failed: sweep.failed })
    }
  }
  session.stopHeartbeat?.()
  if (session.lock !== null) await releaseProjectLock(session.lock)
  sessions.delete(key)
}

const pathExists = async (target: string): Promise<boolean> =>
  access(target).then(
    () => true,
    () => false
  )

/** 系统目录不许放项目：写失败时用户看到的是"拒绝访问"，不如提前说清楚 */
function protectedParentReason(parent: string): string | null {
  const roots = [process.env['SystemRoot'], process.env['ProgramFiles'], process.env['ProgramFiles(x86)']]
  for (const root of roots) {
    if (typeof root === 'string' && root !== '' && isWithinRoot(root, parent)) {
      return `不能把项目创建在系统目录 ${root} 里，请换一个普通文件夹`
    }
  }
  return null
}

/** 从父目录向上找最近的项目根：项目不允许嵌套，否则两把锁与两套缓存会互相踩 */
async function projectAncestorOf(parent: string): Promise<string | null> {
  let current = path.resolve(parent)
  for (;;) {
    if (await pathExists(path.join(current, PROJECT_FILES.data))) return current
    const next = path.dirname(current)
    if (next === current) return null
    current = next
  }
}

async function suggestProjectName(parentRoot: string, name: string): Promise<string | null> {
  for (let step = 2; step <= PROJECT_CREATE.maxSuggestionAttempts; step += 1) {
    const suffix = `-${step}`
    const base = sanitizeNameSegment(name.slice(0, Math.max(1, PROJECT_NAME_MAX_LENGTH - suffix.length)))
    if (base === null) continue
    const candidate = `${base}${suffix}`
    if (!(await pathExists(path.join(parentRoot, candidate)))) return candidate
  }
  return null
}

/**
 * 新建项目（FR-PROJ-01）：在用户选的父目录下建出项目文件夹与初始 `project.json`。
 * 只建不打开 —— 进入编辑界面仍走 `project:open`，锁、会话与只读降级都只有那一套流程。
 *
 * 预检在写任何字节之前：父目录存在、不是系统目录、不是另一个项目的内部、剩余空间够用、
 * 同名不覆盖。失败时把这个新建了一半的文件夹删掉，不给用户留一个"看起来像项目"的空壳。
 */
export async function createProject(parent: string, rawName: string): Promise<CreateProjectOutcome> {
  const parsed = projectNameSchema.safeParse(rawName)
  if (!parsed.success) {
    return { kind: 'refused', reason: parsed.error.issues[0]?.message ?? '项目名不合法' }
  }
  const name = parsed.data
  const parentRoot = path.resolve(parent)

  const parentStat = await stat(parentRoot).catch(() => null)
  if (parentStat === null || !parentStat.isDirectory()) {
    return { kind: 'refused', reason: '父目录不存在或不是文件夹，请重新选择' }
  }
  const protectedReason = protectedParentReason(parentRoot)
  if (protectedReason !== null) return { kind: 'refused', reason: protectedReason }
  const ancestor = await projectAncestorOf(parentRoot)
  if (ancestor !== null) {
    return {
      kind: 'refused',
      reason: `父目录在项目「${path.basename(ancestor)}」内部，项目不能嵌套创建`
    }
  }

  const free = await statfs(parentRoot).catch(() => null)
  if (free !== null && free.bavail * free.bsize < PROJECT_CREATE.minFreeBytes) {
    const availableGb = (free.bavail * free.bsize) / 1024 ** 3
    return {
      kind: 'refused',
      reason: `父目录所在磁盘只剩 ${availableGb.toFixed(1)}GB，新建项目至少需要 ${(PROJECT_CREATE.minFreeBytes / 1024 ** 3).toFixed(0)}GB`
    }
  }

  const target = path.join(parentRoot, name)
  if (await pathExists(target)) {
    const suggestion = await suggestProjectName(parentRoot, name)
    return suggestion === null
      ? { kind: 'refused', reason: `「${name}」已存在，且找不到可用的替代名字，请换一个` }
      : { kind: 'conflict', suggestion }
  }

  try {
    await mkdir(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const suggestion = await suggestProjectName(parentRoot, name)
      return suggestion === null
        ? { kind: 'refused', reason: `「${name}」已存在，且找不到可用的替代名字，请换一个` }
        : { kind: 'conflict', suggestion }
    }
    return { kind: 'refused', reason: `创建项目文件夹失败：${userReason(error)}` }
  }

  try {
    const document = projectDocumentSchema.parse(createEmptyDocument(name, randomUUID()))
    await ensureProjectSkeleton(target)
    const staging = projectPath(target, PROJECT_FILES.staging)
    await writeAndSync(staging, JSON.stringify(document, null, 2))
    await rename(staging, projectPath(target, PROJECT_FILES.data))
    return { kind: 'created', root: target }
  } catch (error) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    return { kind: 'refused', reason: `写入初始项目文件失败：${userReason(error)}` }
  }
}
