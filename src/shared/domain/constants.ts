/** 跨进程共享常量的唯一来源（AGENTS.md §2.2：禁止在业务代码中散落魔法数值与路径） */

/** 项目文件读取协议，用法 `pzfile://<根名>/<相对路径>`（总体设计稿 §5） */
export const PZFILE_SCHEME = 'pzfile'

/** 协议已授权的根名。应用自身资源根用于开发探针；项目根由主进程在打开项目时注册 */
export const PZFILE_ROOT_APP = 'app'

/** 当前项目的根名：界面取缩略图与派生图只用这一个名字（AGENTS.md §3.3） */
export const PZFILE_ROOT_PROJECT = 'project'

/** 项目文件夹的固定文件名（总体设计稿 §3） */
export const PROJECT_FILES = {
  data: 'project.json',
  backup: 'project.json.bak',
  lock: 'project.json.lock',
  staging: 'project.json.tmp',
  /** 主文件损坏且备份可用时，把损坏文本另存为此名供人工诊断 */
  damaged: 'project.json.corrupt'
} as const

/**
 * 项目内固定目录（总体设计稿 §3）：一律写成相对项目根的 POSIX 风格路径，
 * 交给 `projectPath` / `resolveInRoot` 拼接，禁止各处自写分隔符。
 * 除 `photos/` 外全部是可丢弃缓存，缺失即重建（AGENTS.md §5.5）。
 */
export const PROJECT_DIRS = {
  /** 原图目录：字节级拷贝、永不改写（AGENTS.md §5.6） */
  photos: 'photos',
  thumbnails: 'thumbnails',
  derivedPreview: 'derived/preview',
  derivedPrint: 'derived/print',
  derivedHeic: 'derived/heic',
  export: 'export',
  /** 导入与导出的半成品目录，持有项目锁时清扫 */
  scratch: '.tmp'
} as const

/** 项目内固定目录的取值类型：任何要"按档位取派生图"的接口都用它，不接受自由字符串 */
export type ProjectDir = (typeof PROJECT_DIRS)[keyof typeof PROJECT_DIRS]

/** 打开项目时保证存在的目录骨架 */
export const PROJECT_SKELETON_DIRS: readonly string[] = Object.values(PROJECT_DIRS)

/**
 * 派生档（总体设计稿 §5）：界面与导出都按**档名**说话，不在各处自拼目录，
 * 避免"预览取的那一档"与"导出写的那一档"长得不一样。
 * 缩略图在导入时生成、预览档打开后按需补齐、打印档导出前批量补齐。
 */
export const DERIVED_TIER_NAMES = ['thumb', 'preview', 'print'] as const
export type DerivedTier = (typeof DERIVED_TIER_NAMES)[number]

export const DERIVED_TIERS: Record<DerivedTier, ProjectDir> = {
  thumb: PROJECT_DIRS.thumbnails,
  preview: PROJECT_DIRS.derivedPreview,
  print: PROJECT_DIRS.derivedPrint
}

/**
 * 项目锁心跳间隔与陈旧阈值，陈旧锁可抢占（总体设计稿 §7）。
 * `textWidth`：锁文本的定宽字节数 —— 心跳用 `r+` 原地覆写，文本必须**永远同长**，
 * 否则"写短文本 → 截断"之间有个窗口，并发读会看到上一任持有者留下的尾巴（解析失败）。
 * 256 足够覆盖 `pid`（≤10 位）+ 主机名（DNS 单标签 ≤63）+ 定长 ISO 时间戳与 JSON 骨架。
 */
export const PROJECT_LOCK = {
  heartbeatMs: 3000,
  staleMs: 10000,
  readRetryMs: 20,
  textWidth: 256
} as const

/** `aspect` 与显示宽高的一致性容差（不变式 I-07） */
export const ASPECT_EPSILON = 1e-3

/**
 * 朝向判定的宽高比门限（总体设计稿 §4.2.1，按**显示**宽高比，派生图已摆正）：
 * 小于 `portrait` 记竖图，大于 `landscape` 记横图，其间是方图。
 * 排版、模板 `accept` 校验与界面提示共用这一处，不允许各处自定阈值。
 */
export const ORIENTATION_BOUNDS = { portrait: 0.95, landscape: 1.05 } as const

/** 项目名长度上限（FR-PROJ-01） */
export const PROJECT_NAME_MAX_LENGTH = 60

/**
 * 照片主名长度上限（不含扩展名，FR-PHOTO-04 的重命名输入框与命令层共用这一个口径）：
 * 留足空间给项目路径 + `photos/` + 派生的 `derived/heic/<uuid>.jpg`，
 * 避免撞 Windows 的 260 字符路径墙（超过时 sharp 与 rename 都会以 ENOENT/ENAMETOOLONG 收场）。
 */
export const PHOTO_NAME_MAX_LENGTH = 80

/**
 * 新建项目的默认版面（FR-PROJ-01）：A4 纵向、四边 15mm、显示页码。
 * 这些值同时是“显示区”与元素初始尺寸的唯一口径，界面不另写一份。
 */
export const DEFAULT_PROJECT = {
  orientation: 'portrait',
  marginsMm: 15
} as const

/** 新建项目的父目录预检（FR-PROJ-01）：剩余空间下限与同名建议的最大尝试次数 */
export const PROJECT_CREATE = {
  minFreeBytes: 2 * 1024 ** 3,
  maxSuggestionAttempts: 20
} as const

/** 诊断日志只留在内存里的最近条数（FR-EDIT-04）：够复盘一次操作，又不会长期占内存 */
export const DIAGNOSTICS = { limit: 200 } as const

/** 单张照片描述的字符上限（FR-DESC-01） */
export const DESCRIPTION_MAX_CHARS = 2000

/** 描述字数接近上限时改为显示剩余字数（FR-DESC-01：2000 字上限，1800 起提示） */
export const DESCRIPTION_WARN_CHARS = 1800

/**
 * 自由版面的默认尺寸（FR-LAYOUT-01）：照片拖入时按显示区宽度比例给初始大小，
 * 描述紧贴照片下方；字号上下限与行高是版面的唯一数值来源，界面滑块不另写。
 */
export const PAGE_ELEMENTS = {
  photoWidthRatio: 0.6,
  photoMaxHeightRatio: 0.8,
  photoMinWidthMm: 30,
  descriptionGapMm: 4,
  descriptionWidthRatio: 1,
  fontSizePt: 9,
  minFontSizePt: 6,
  maxFontSizePt: 36,
  lineHeight: 1.6,
  minTextHeightMm: 6
} as const

/** 边距范围（FR-LAYOUT-01）：0 会让内容贴边，60 已是 A4 短边的近三分之一 */
export const PAGE_MARGINS = { minMm: 0, maxMm: 60 } as const

/** 页码：画在页脚内侧，字号与距底边的距离固定，不进用户可控设置（FR-LAYOUT-05） */
export const PAGE_NUMBER = { fontSizePt: 9, bottomOffsetMm: 6 } as const

/**
 * 版面字体白名单（AGENTS.md §3.9、总体设计稿 §4.5）：**内置**且**可嵌入可再分发**的家族名。
 * 家族名刻意与源字体不同名：子集化是对源字体的修改，OFL 的保留字体名不得沿用到修改版；
 * 且不同名可确保本机装了同款字体时也不会被系统字体静默替换，缺字只能显式回落。
 * 新增家族必须同时补上随包资产与许可证。
 */
export const LAYOUT_FONT_FAMILIES = ['PZ Serif'] as const
export type LayoutFontFamily = (typeof LAYOUT_FONT_FAMILIES)[number]

/**
 * 内置字体资产在 PDF 里的 PostScript 名（`scripts/build-fonts.mjs` 用 `sourceSuffix` 断言把住）。
 * Chromium 把 CFF/WOFF2 版面的字形以 **Type3** 内嵌，字体名取自 `FontDescriptor` 而不是 CSS 家族名，
 * 所以 PDF 自检按这份名单判断"仍是内置字体"：出现别的名字就说明有字形回落到了系统字体。
 */
export const LAYOUT_FONT_EMBED_NAMES = ['NotoSerifSC-Regular', 'NotoSerifSC-Bold'] as const

/**
 * 应用自带资源的目录（相对应用根）与其中的子目录名（AGENTS.md §8.4：模板与字体禁止散落到 `src/`）。
 * 渲染进程取用写法固定为 `pzfile://app/<APP_RESOURCES_DIR>/<子目录>/<文件>`，
 * 主进程侧的绝对路径由 `src/main/appResources` 拼接，两处都从这里派生（SSOT）。
 */
export const APP_RESOURCES_DIR = 'resources'
export const APP_ASSET_DIRS = { fonts: 'fonts' } as const

/** 空槽位的默认裁切视点，版面居中（D-10） */
export const DEFAULT_FOCUS = 0.5

/* ---------------------------------- 图像管线 ---------------------------------- */

/**
 * 导入支持的图片格式（需求文档 FR-PHOTO-01）：键是格式，值是可接受的扩展名（小写）。
 * 落盘保留用户给的扩展名写法，格式判定见 `shared/domain/photo/imageFormat.ts`。
 */
export const IMAGE_FORMAT_EXTENSIONS = {
  jpeg: ['jpg', 'jpeg'],
  png: ['png'],
  webp: ['webp'],
  heic: ['heic']
} as const

/** 面向用户的格式写法：清单只此一份，提示语从这里派生，不与白名单分叉 */
export const IMAGE_FORMAT_LABELS: Record<keyof typeof IMAGE_FORMAT_EXTENSIONS, string> = {
  jpeg: 'JPG/JPEG',
  png: 'PNG',
  webp: 'WebP',
  heic: 'HEIC'
}

/**
 * 导入准入表（需求文档 FR-PHOTO-01）：**识别得出**与**允许导入**是两件事，
 * `IMAGE_FORMAT_EXTENSIONS` 管前者，这张表管后者。
 * 每一种格式都必须表态（类型强制），不放行的必须给出面向用户的说法 —— 说清下一步怎么办，
 * 而不是让人以为文件坏了。HEIC 已开放：解码走 `heic-decode`，多图容器取面积最大的主图，
 * 单张解码失败只记该文件的失败、不阻断整批（总体设计稿 §5、§10.1）。
 */
type ImageFormatAdmission = { allowed: true } | { allowed: false; reason: string }

export const IMAGE_FORMAT_ADMISSION: Record<keyof typeof IMAGE_FORMAT_EXTENSIONS, ImageFormatAdmission> = {
  jpeg: { allowed: true },
  png: { allowed: true },
  webp: { allowed: true },
  heic: { allowed: true }
}

/** 缩略图档（总体设计稿 §5）：列表与网格只用它，界面任何地方不加载原图 */
export const THUMBNAIL = { longEdgePx: 400, quality: 78 } as const

/**
 * 预览档（总体设计稿 §5）：版面预览专用，长边 1600px。
 * 打开项目后按需补齐（`preview:ensure`），缺失不阻塞主流程（AGENTS.md §5.5）。
 */
export const PREVIEW_DERIVED = { longEdgePx: 1600, quality: 82 } as const

/**
 * 打印档（总体设计稿 §5）：导出前按版面放置尺寸 × 300DPI 求 `needPx`，
 * 取首个 ≥ 需要的离散长边档位；超过最大档位时用原图档（不缩放，但受 `IMAGE_PIPELINE.maxPixels` 约束）。
 * 离散化而非精确像素，避免微调 `focus` 就触发全量重转（AGENTS.md §6.2）。
 */
export const PRINT_DERIVED = {
  quality: 90,
  tiersPx: [1600, 2480, 3200] as const,
  /** 300DPI 下每毫米的像素数（= 300 / 25.4），只由 printNeedPx 使用 */
  pxPerMm: 300 / 25.4
} as const

/**
 * HEIC 解码产物（总体设计稿 §5）：摆正后的位图，是 HEIC 后续所有档位的图片来源，
 * 质量取高值以免与打印档形成两次明显损失。
 */
export const HEIC_DERIVED = { quality: 92 } as const

/**
 * 图像处理并发与超大图阈值（总体设计稿 §5、需求文档 FR-PHOTO-01）。
 * `progressThrottleMs`：导入进度的跨进程合并窗口，小图批量时避免每秒上百次广播与重绘。
 */
export const IMAGE_PIPELINE = {
  concurrency: 4,
  maxPixels: 40_000_000,
  progressThrottleMs: 100
} as const

/** 拷贝与哈希共用的读块大小：1MiB */
export const COPY_CHUNK_BYTES = 1 << 20

/**
 * 文档自动落盘的防抖窗口（总体设计稿 §7 保存策略）：顺序调整与描述编辑共用这一处，
 * 不在各组件里各写一份延时。
 */
export const PROJECT_SAVE = { debounceMs: 800 } as const

/**
 * 撤销栈（需求文档 FR-EDIT-01、总体设计稿 §7）：快照上限与描述连续输入的合并窗口。
 * 合并窗口取落盘防抖同一时长 —— 一次"停下来之前"的连续输入算一步，与用户对"一次操作"的直觉一致。
 */
export const DOCUMENT_HISTORY = {
  limit: 50,
  mergeWindowMs: PROJECT_SAVE.debounceMs
} as const

/**
 * 文件名排序的折叠 locale（需求文档 FR-ORDER-02）。首版界面只有中文一种，
 * 等 FR-SET-04 落地方言再改成跟随设置，不散落字符串。
 */
export const NAME_SORT_LOCALE = 'zh-Hans-CN'

/**
 * 照片列表的行几何（需求文档 FR-PHOTO-02）：虚拟滚动要求行高固定，所以这个数值由界面侧
 * 唯一持有并直接写进行内样式，CSS 里不再重复一遍，避免两处真值漂移。
 */
export const PHOTO_LIST = {
  rowHeightPx: 76,
  thumbEdgePx: 56,
  overscan: 6,
  summaryMaxChars: 60
} as const

/** 编辑器窗口最小尺寸与初始尺寸（需求文档 §7.2） */
export const EDITOR_WINDOW = {
  minWidth: 1280,
  minHeight: 800,
  width: 1440,
  height: 900
} as const

/** 打印窗口在屏幕上不展示，尺寸只影响调试观感 */
export const PRINT_WINDOW = { width: 1000, height: 700 } as const

/** 版面几何一律以 mm 为单位（总体设计稿 §3） */
export const PAGE_A4 = { widthMm: 210, heightMm: 297 } as const

/** CSS 像素与毫米的唯一换算（96dpi）：预览求"适应窗口"的缩放比时用，不散落 25.4 */
export const CSS_PX_PER_MM = 96 / 25.4

/**
 * 编辑器里版面预览的缩放（`transform: scale`，见 §4.1）：
 * 只影响预览面板的观感，不参与任何版面几何。
 * `fitPaddingPx` 是"适应窗口"时页面四周留的像素边距，仅用于求缩放比。
 */
export const EDITOR_PREVIEW = {
  zoom: 0.42,
  minZoom: 0.2,
  maxZoom: 1.5,
  zoomStep: 0.1,
  fitPaddingPx: 32
} as const

/**
 * 拖动时的吸附阈值（编辑器交互）：单位 mm。
 * 描述框中心离同一页上照片中心不超过这个距离时，横向对齐成轴对称。
 */
export const EDITOR_SNAP = { centerThresholdMm: 1.5 } as const

/** 工作区页面缩略图栏：缩略图按页宽换算缩放，宽度只在这里定义 */
export const EDITOR_PAGE_RAIL = { thumbWidthPx: 104 } as const

/** A4 的两种朝向：项目级唯一设置，所有页面共用（FR-LAYOUT-01） */
export const PAGE_ORIENTATIONS = ['portrait', 'landscape'] as const
export type PageOrientation = (typeof PAGE_ORIENTATIONS)[number]

/** 迁移与旧常量仍按尺寸键识别；自由版面只存朝向，页面几何由 `pageFrame` 派生 */
export const PAGE_SIZE_KEYS = ['A4-portrait', 'A4-landscape'] as const
export type PageSizeKey = (typeof PAGE_SIZE_KEYS)[number]

export const PAGE_SIZES: Record<PageSizeKey, { widthMm: number; heightMm: number }> = {
  'A4-portrait': PAGE_A4,
  'A4-landscape': { widthMm: PAGE_A4.heightMm, heightMm: PAGE_A4.widthMm }
}

/** 导出画质档（需求文档 FR-EXPORT-01）：文档 `export.quality` 与导出对话框共用这一份枚举 */
export const EXPORT_QUALITY = ['screen', 'dpi300', 'original'] as const
export type ExportQuality = (typeof EXPORT_QUALITY)[number]

export const EXPORT_QUALITY_LABELS: Record<ExportQuality, string> = {
  screen: '屏幕档（体积小）',
  dpi300: '300DPI（默认）',
  original: '原图档（体积可能极大）'
}

/**
 * 导出流水线（总体设计稿 §6）：批次大小、体积预警与体积估算系数集中在这里。
 * `bytesPerPixel` 是 JPEG 的经验值，只用于"预计体积区间"，不作为任何硬性上限。
 */
export const EXPORT_PIPELINE = {
  batchPages: 10,
  /** 版面报到的最长等待：渲染进程崩溃或入口加载失败不会自己发就绪事件，必须由导出侧收口 */
  printReadyTimeoutMs: 180_000,
  oversizeMb: 100,
  hugeMb: 400,
  pageOverheadBytes: 80 * 1024,
  bytesPerPixel: { screen: 0.22, dpi300: 0.34, original: 0.34 },
  sizeRange: { low: 0.75, high: 1.35 },
  diskMarginFactor: 1.2
} as const
