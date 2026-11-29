import { z } from 'zod'
import { DERIVED_TIER_NAMES, PAGE_SIZE_KEYS } from '@shared/domain/constants'
import { issueSchema } from '@shared/domain/project/invariants'
import { templateSchema } from '@shared/domain/template/schema'
import {
  forwardCompatibleDocumentSchema,
  photoSchema,
  projectDocumentSchema,
  projectNameSchema,
  sha256Schema
} from '@shared/domain/project/schema'

/**
 * IPC 契约的唯一来源：主进程实现、预加载桥、渲染进程调用都从这里取类型，
 * 任何一侧都不允许出现裸对象跨进程传输（AGENTS.md §3.4）。
 *
 * 会进出血流的数据形状（照片项、判定结果、项目文档）一律复用 `shared/domain` 里的
 * zod 定义，这里只组合、不重述，避免"传输层放行、领域层拒绝"的分叉。
 */

export const appInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  platform: z.string(),
  electron: z.string(),
  chrome: z.string(),
  userDataPath: z.string(),
  packaged: z.boolean()
})
export type AppInfo = z.infer<typeof appInfoSchema>

/* ---------------------------------- 项目 ---------------------------------- */

/** 打开成功后交给界面的全部状态：文档 + 需要用户确认的修复项 + 只读降级原因 */
export const openedProjectSchema = z.object({
  root: z.string(),
  document: projectDocumentSchema,
  /** 打开时自动修复的项，界面需列出并由用户确认后才写盘（禁止静默改用户文件） */
  fixes: z.array(issueSchema),
  warnings: z.array(issueSchema),
  /** 原图文件已不在 `photos/` 内的照片（I-06），排版时临时摘除 */
  missingPhotoIds: z.array(z.string()),
  readOnlyReason: z.string().nullable()
})
export type OpenedProject = z.infer<typeof openedProjectSchema>

export const projectOpenOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('opened'), project: openedProjectSchema }),
  z.object({ kind: z.literal('not-a-project') }),
  z.object({ kind: z.literal('already-open') }),
  /** 文件版本高于应用：只读展示内容，不加锁也不建会话，绝不写回（FR-PROJ-02） */
  z.object({
    kind: z.literal('newer-version'),
    root: z.string(),
    version: z.number().int(),
    document: forwardCompatibleDocumentSchema
  }),
  /** 主文件与备份都无法判读：不加载文档，只给恢复指引，且不覆盖任何文件 */
  z.object({ kind: z.literal('corrupt'), errors: z.array(issueSchema), inspected: z.array(z.string()) })
])
export type OpenOutcome = z.infer<typeof projectOpenOutcomeSchema>

export const projectSaveOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('saved'), document: projectDocumentSchema }),
  z.object({ kind: z.literal('rejected'), errors: z.array(issueSchema) }),
  z.object({ kind: z.literal('refused'), reason: z.string() }),
  z.object({ kind: z.literal('not-open') }),
  /** 磁盘上的文件不是我们上次写下的那份：外部改动，由界面决定重载还是覆盖 */
  z.object({ kind: z.literal('conflict'), diskMtimeMs: z.number() })
])
export type SaveOutcome = z.infer<typeof projectSaveOutcomeSchema>

/** 新建项目（FR-PROJ-01）：名称在契约层就按项目名的同一套规则收窄 */
export const createProjectInputSchema = z.object({
  parent: z.string().min(1, '请选择项目要放在哪个文件夹里'),
  name: projectNameSchema
})
export type CreateProjectInput = z.infer<typeof createProjectInputSchema>

export const createProjectOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('created'), root: z.string() }),
  /** 同名文件夹已存在：给出一个可用的建议名，由用户在对话框里确认或改掉 */
  z.object({ kind: z.literal('conflict'), suggestion: z.string() }),
  z.object({ kind: z.literal('refused'), reason: z.string() })
])
export type CreateProjectOutcome = z.infer<typeof createProjectOutcomeSchema>

/** 删除项目（FR-PROJ-05）：输入名必须与项目名一致，默认回收站，永久删除需界面二次确认 */
export const deleteProjectInputSchema = z.object({
  root: z.string().min(1),
  name: projectNameSchema,
  permanent: z.boolean()
})
export type DeleteProjectInput = z.infer<typeof deleteProjectInputSchema>

export const deleteProjectOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('deleted'), permanent: z.boolean() }),
  z.object({ kind: z.literal('refused'), reason: z.string() }),
  z.object({ kind: z.literal('failed'), reason: z.string() })
])
export type DeleteProjectOutcome = z.infer<typeof deleteProjectOutcomeSchema>

/** 项目占用（FR-SET-02、FR-PROJ-05）：缓存与整项目两个口径，设置页与删除确认各取所需 */
export const projectUsageSchema = z.object({
  cacheBytes: z.int().min(0),
  cacheFiles: z.int().min(0),
  totalBytes: z.int().min(0),
  totalFiles: z.int().min(0)
})
export type ProjectUsage = z.infer<typeof projectUsageSchema>

export const cacheClearOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('cleared'),
    clearedBytes: z.int().min(0),
    clearedFiles: z.int().min(0)
  }),
  z.object({ kind: z.literal('refused'), reason: z.string() })
])
export type CacheClearOutcome = z.infer<typeof cacheClearOutcomeSchema>

/* ---------------------------------- 导入 ---------------------------------- */

/** 命中重复哈希时的处置：`ask` 让界面先问用户，`skip` 丢弃，`keep` 照旧导入 */
export const duplicatePolicySchema = z.enum(['ask', 'skip', 'keep'])
export type DuplicatePolicy = z.infer<typeof duplicatePolicySchema>

/** 与之重复的对象：已有照片由界面按 `hash` 回查序号，本批内的重复直接点名文件 */
export const duplicateOfSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing') }),
  z.object({ kind: z.literal('batch'), sourceFile: z.string() })
])
export type DuplicateOf = z.infer<typeof duplicateOfSchema>

export const duplicateHitSchema = z.object({
  sourceFile: z.string(),
  hash: sha256Schema,
  duplicateOf: duplicateOfSchema
})
export type DuplicateHit = z.infer<typeof duplicateHitSchema>

export const importFailureSchema = z.object({ sourceFile: z.string(), reason: z.string() })
export type ImportFailure = z.infer<typeof importFailureSchema>

export const importWarningSchema = z.object({ sourceFile: z.string(), message: z.string() })
export type ImportWarning = z.infer<typeof importWarningSchema>

const importDuplicatesVariant = z.object({
  kind: z.literal('duplicates'),
  duplicates: z.array(duplicateHitSchema)
})

const importPhotosVariant = z.object({
  kind: z.literal('imported'),
  photos: z.array(photoSchema),
  failures: z.array(importFailureSchema),
  skipped: z.array(duplicateHitSchema),
  warnings: z.array(importWarningSchema)
})

/** 导入管线本身的结果：要么先要用户表态，要么落了照片（可能附带逐个失败项） */
export const importOutcomeSchema = z.discriminatedUnion('kind', [importDuplicatesVariant, importPhotosVariant])
export type ImportOutcome = z.infer<typeof importOutcomeSchema>

const importRefusedVariant = z.object({
  /** 项目没打开或处于只读降级：一个字节的写入都不允许发生（AGENTS.md §3.6） */
  kind: z.literal('refused'),
  reason: z.string()
})

/** 跨进程返回给界面的导入结果 */
export const photoImportResultSchema = z.discriminatedUnion('kind', [
  importDuplicatesVariant,
  importPhotosVariant,
  importRefusedVariant
])
export type PhotoImportResult = z.infer<typeof photoImportResultSchema>

export const photoImportInputSchema = z.object({
  /** 一次导入的身份：进度事件与取消都按它配对，界面自己生成（UUID） */
  requestId: z.uuid(),
  root: z.string().min(1),
  /** 用户选中的源文件绝对路径，顺序即导入顺序 */
  files: z.array(z.string().min(1)).min(1),
  duplicatePolicy: duplicatePolicySchema,
  /** 文档里已有的照片哈希，去重提示据此给出；顺序真值仍在界面侧，这里只当索引用 */
  existingHashes: z.array(sha256Schema)
})
export type PhotoImportInput = z.infer<typeof photoImportInputSchema>

export const photoImportProgressSchema = z.object({
  requestId: z.uuid(),
  total: z.number().int().min(1),
  done: z.number().int().min(0),
  currentFile: z.string(),
  phase: z.enum(['hash', 'derive'])
})
export type PhotoImportProgress = z.infer<typeof photoImportProgressSchema>

/** 模板配置的类型就是模板契约本身，不在传输层再写一份形状（AGENTS.md §5.1） */
export type { Template } from '@shared/domain/template/schema'

/**
 * 模板选择界面的清单（FR-LAYOUT-04）：只给身份与**由版式派生**的可用尺寸，
 * 不另存"模板支持的尺寸"清单（§4.1），界面也不解析模板文件。
 */
export const templateSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  pageSizes: z.array(z.enum(PAGE_SIZE_KEYS))
})
export type TemplateSummary = z.infer<typeof templateSummarySchema>

/** 交给打印窗口的一份版面输入：文档快照 + 用哪一档派生图（§6 第 3 步） */
export const printSnapshotSchema = z.object({
  document: projectDocumentSchema,
  tier: z.enum(DERIVED_TIER_NAMES)
})
export type PrintSnapshot = z.infer<typeof printSnapshotSchema>

/** 交到界面的一条预览档结果：缺图逐张失败，不阻断整批（§5 缓存可丢弃） */
export const previewFailureSchema = z.object({ photoId: z.uuid(), reason: z.string() })
export type PreviewFailure = z.infer<typeof previewFailureSchema>

/** 派生档（缩略图/预览）补齐的输入：只给"哪几张、文件名是什么"，路径拼法留在主进程（AGENTS.md §5.3） */
export const derivedEnsureInputSchema = z.object({
  requestId: z.uuid(),
  root: z.string().min(1),
  photos: z.array(z.object({ id: z.uuid(), fileName: z.string().min(1) }))
})
export type DerivedEnsureInput = z.infer<typeof derivedEnsureInputSchema>

export const derivedEnsureResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('done'),
    generated: z.number().int().min(0),
    skipped: z.number().int().min(0),
    failures: z.array(previewFailureSchema)
  }),
  z.object({ kind: z.literal('cancelled') }),
  z.object({ kind: z.literal('refused'), reason: z.string() })
])
export type DerivedEnsureResult = z.infer<typeof derivedEnsureResultSchema>

/** 应用菜单里由界面负责执行的命令：菜单只发意图，具体流程仍归各面板自己 */
export const menuCommandSchema = z.enum(['open-project', 'import-photos', 'close-project'])
export type MenuCommand = z.infer<typeof menuCommandSchema>

/* --------------------------------- 诊断 ---------------------------------- */

/** 渲染进程上报告只允许三种级别与短消息，避免把整段文本塞进诊断包 */
export const diagnosticReportInputSchema = z.object({
  level: z.enum(['info', 'warn', 'error']),
  message: z.string().min(1).max(2000),
  context: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
})
export type DiagnosticReportInput = z.infer<typeof diagnosticReportInputSchema>

export const diagnosticExportOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('exported'), path: z.string() }),
  z.object({ kind: z.literal('cancelled') }),
  z.object({ kind: z.literal('failed'), reason: z.string() })
])
export type DiagnosticExportOutcome = z.infer<typeof diagnosticExportOutcomeSchema>

/* ---------------------------------- 导出 ---------------------------------- */

/** 失败阶段：界面据此说清"卡在哪一步"，日志与重试建议也按它归类（FR-EXPORT-01） */
export const exportStageSchema = z.enum(['preflight', 'derive', 'print', 'merge', 'fonts', 'write'])
export type ExportStage = z.infer<typeof exportStageSchema>

/** 导出输入：文档快照 + 用户选定的绝对输出路径；画质与含封面在文档的 `export` 里（SSOT） */
export const exportInputSchema = z.object({
  requestId: z.uuid(),
  root: z.string().min(1),
  document: projectDocumentSchema,
  outputPath: z.string().min(1)
})
export type ExportInput = z.infer<typeof exportInputSchema>

export const exportProgressSchema = z.object({
  requestId: z.uuid(),
  stage: z.enum(['derive', 'print']),
  done: z.number().int().min(0),
  total: z.number().int().min(0),
  /** 当前照片文件名或页区间，界面直接展示 */
  label: z.string()
})
export type ExportProgress = z.infer<typeof exportProgressSchema>

export const exportResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('done'),
    path: z.string(),
    pages: z.number().int().min(1),
    bytes: z.number().int().min(1),
    fonts: z.array(z.string())
  }),
  z.object({ kind: z.literal('cancelled') }),
  z.object({ kind: z.literal('failed'), stage: exportStageSchema, reason: z.string() })
])
export type ExportResult = z.infer<typeof exportResultSchema>

/* ---------------------------------- 通道 ---------------------------------- */

/** 请求—响应通道 */
export const invokeContract = {
  'app:get-info': {
    input: z.void(),
    output: appInfoSchema
  },
  /**
   * 打印窗口渲染的是**当前文档的一份快照 + 指定派生档**（总体设计稿 §6 第 3 步"注入文档快照 + tier"）：
   * 每次开窗都重建版面，绝不复用上一份，这是导出结果与界面一致的前提。
   * 快照经主进程中转（打印窗口是另一个渲染进程，读不到编辑器窗口的 store）。
   */
  'print-window:open': {
    input: printSnapshotSchema,
    output: z.object({ windowId: z.number().int() })
  },
  /** 打印窗口挂载后一次性取走快照：取不到就是窗口被重载过，界面报错而不是渲染一份来历不明的版面 */
  'print-window:take': {
    input: z.void(),
    output: z.object({ snapshot: printSnapshotSchema.nullable() })
  },
  /** 打印窗口自身上报"版面已渲染完成"，主进程据此广播给编辑器窗口。0 页合法（尚未自动排版） */
  'print-window:report-ready': {
    input: z.object({ pages: z.number().int().min(0) }),
    output: z.void()
  },
  'print-window:close': {
    input: z.void(),
    output: z.void()
  },
  /** 原生文件夹选择器：界面碰不到 `node:*`，只能请主进程代问（AGENTS.md §3.1） */
  'dialog:pick-project-folder': {
    input: z.void(),
    output: z.object({ root: z.string().nullable() })
  },
  /** 新建项目的父目录选择：允许在对话框里新建文件夹 */
  'dialog:pick-project-parent': {
    input: z.void(),
    output: z.object({ root: z.string().nullable() })
  },
  /** 原生文件选择器，只放行导入格式 */
  'dialog:pick-photos': {
    input: z.void(),
    output: z.object({ files: z.array(z.string()) })
  },
  'project:open': {
    input: z.object({ root: z.string().min(1) }),
    output: projectOpenOutcomeSchema
  },
  'project:close': {
    input: z.object({ root: z.string().min(1) }),
    output: z.void()
  },
  'project:save': {
    input: z.object({ root: z.string().min(1), document: projectDocumentSchema }),
    output: projectSaveOutcomeSchema
  },
  /** 新建项目只负责建出文件夹与初始 `project.json`；进入编辑界面仍走 `project:open` */
  'project:create': {
    input: createProjectInputSchema,
    output: createProjectOutcomeSchema
  },
  /** 删除项目：调用方必须先关闭项目；主进程仍会再验一次锁与输入名 */
  'project:delete': {
    input: deleteProjectInputSchema,
    output: deleteProjectOutcomeSchema
  },
  /** 缓存占用与清理（FR-SET-02、FR-PHOTO-06）：清理后界面触发缩略图/预览重建 */
  'cache:stats': {
    input: z.object({ root: z.string().min(1) }),
    output: projectUsageSchema
  },
  'cache:clear': {
    input: z.object({ root: z.string().min(1) }),
    output: cacheClearOutcomeSchema
  },
  /**
   * 预览档按需补齐（总体设计稿 §5、FR-PREVIEW-01）：已有的跳过、缺的从原图生成。
   * 目录与缓存管理归主进程，界面只说"这文书里有哪些照片"。
   */
  'preview:ensure': {
    input: derivedEnsureInputSchema,
    output: derivedEnsureResultSchema
  },
  'preview:cancel': {
    input: z.object({ requestId: z.uuid() }),
    output: z.object({ cancelled: z.boolean() })
  },
  /** 缩略图补齐（T4-CACHE）：与预览档共用同一条管线，只是档位不同 */
  'thumb:ensure': {
    input: derivedEnsureInputSchema,
    output: derivedEnsureResultSchema
  },
  'thumb:cancel': {
    input: z.object({ requestId: z.uuid() }),
    output: z.object({ cancelled: z.boolean() })
  },
  /** 导出默认目标：项目 `export/` 下的"项目名-时间戳.pdf"，重名由主进程追加序号 */
  'export:default-target': {
    input: z.object({ root: z.string().min(1), projectName: z.string().min(1) }),
    output: z.object({ path: z.string().min(1) })
  },
  /** 原生保存对话框：界面碰不到 `node:*`，选路径只能请主进程代问（AGENTS.md §3.1） */
  'export:pick-path': {
    input: z.object({ defaultPath: z.string().min(1) }),
    output: z.object({ path: z.string().nullable() })
  },
  'export:start': {
    input: exportInputSchema,
    output: exportResultSchema
  },
  'export:cancel': {
    input: z.object({ requestId: z.uuid() }),
    output: z.object({ cancelled: z.boolean() })
  },
  /** 只允许揭示最近一次成功导出的文件，不接受界面传入任意路径 */
  'export:reveal-last': {
    input: z.void(),
    output: z.object({ revealed: z.boolean() })
  },
  /** 用系统默认程序打开最近一次成功导出的 PDF（FR-EXPORT-04），同样不接受任意路径 */
  'export:open-last': {
    input: z.void(),
    output: z.object({ opened: z.boolean(), reason: z.string().optional() })
  },
  'photo:import': {
    input: photoImportInputSchema,
    output: photoImportResultSchema
  },
  /** 在系统文件管理器中定位项目内的照片拷贝（FR-PHOTO-04）：只接受已打开项目的单个文件名 */
  'photo:reveal': {
    input: z.object({ root: z.string().min(1), fileName: z.string().min(1) }),
    output: z.object({ revealed: z.boolean(), reason: z.string().optional() })
  },
  'photo:import-cancel': {
    input: z.object({ requestId: z.uuid() }),
    output: z.object({ cancelled: z.boolean() })
  },
  /**
   * 取模板全量配置（几何、样式、字体与规则）：模板只有几 KB，直接整体给渲染进程，
   * 由 `shared/magazine` 的渲染器按 `patternId` 取版式，界面不解析也不缓存第二份形状（D-08）。
   */
  'template:get': {
    input: z.object({ id: z.string().min(1) }),
    output: z.object({ template: templateSchema.nullable() })
  },
  /** 模板清单（FR-LAYOUT-04）：只给 id/name 与派生出的可用尺寸，全量配置仍按需单独取 */
  'template:list': {
    input: z.void(),
    output: z.object({ templates: z.array(templateSummarySchema) })
  },
  /** 渲染进程的异常/关键操作上报（FR-EDIT-04）；只进内存环形缓冲，不自动写盘 */
  'diag:report': {
    input: diagnosticReportInputSchema,
    output: z.void()
  },
  /** 用户显式导出诊断包：主进程弹保存框并写文本，返回实际落盘位置 */
  'diag:export': {
    input: z.void(),
    output: diagnosticExportOutcomeSchema
  }
} as const

/** 主进程 → 渲染进程事件通道 */
export const eventContract = {
  /**
   * 会话的真相在主进程（它持有项目锁与 `pzfile` 授权根）：每次打开/切换项目的结果都通知编辑器窗口，
   * 界面只镜像这一份，不自己另记（AGENTS.md §4.3 唯一写入口、总体设计稿 D-12）。
   */
  'project:session': projectOpenOutcomeSchema,
  'project:closed': z.object({ root: z.string() }),
  'print-window:ready': z.object({
    windowId: z.number().int(),
    pages: z.number().int(),
    at: z.string()
  }),
  /** 导入进度走事件流，界面侧禁止轮询（AGENTS.md §3.4） */
  'photo:import-progress': photoImportProgressSchema,
  /** 缩略图/预览档补齐的进度走同一条事件流，靠 `tier` 区分 */
  'derived:progress': z.object({
    requestId: z.uuid(),
    tier: z.enum(['thumb', 'preview']),
    total: z.number().int().min(0),
    done: z.number().int().min(0),
    currentFile: z.string()
  }),
  /** 导出进度（派生档补齐与分批打印两个阶段），界面禁止轮询（AGENTS.md §3.4） */
  'export:progress': exportProgressSchema,
  'menu:command': z.object({ command: menuCommandSchema })
} as const

export type InvokeChannel = keyof typeof invokeContract
export type InvokeInput<C extends InvokeChannel> = z.infer<(typeof invokeContract)[C]['input']>
export type InvokeOutput<C extends InvokeChannel> = z.infer<(typeof invokeContract)[C]['output']>
export type EventChannel = keyof typeof eventContract
export type EventPayload<C extends EventChannel> = z.infer<(typeof eventContract)[C]>

/** preload 暴露到 `window.pz` 的桥接口 */
export interface PzBridge {
  invoke<C extends InvokeChannel>(channel: C, input?: InvokeInput<C>): Promise<InvokeOutput<C>>
  onEvent<C extends EventChannel>(channel: C, handler: (payload: EventPayload<C>) => void): () => void
  /**
   * 拖进窗口的文件 → 磁盘绝对路径（Electron ≥32 起 `File.path` 已移除，只能经 `webUtils` 取）。
   *
   * 形参写成 `unknown` 是因为本文件同时被无 DOM 的 Node 侧类型检查，`File` 在那边不存在；
   * 预加载实现里收窄成 `File`，取不到路径（非磁盘文件、外链拖入）返回 null 由界面拒绝。
   */
  sourcePathOfDroppedFile(file: unknown): string | null
}
