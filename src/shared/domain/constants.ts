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
 * 打印档随 T11 生成；预览档随按需补齐落地；在那之前版面只能取缩略图档。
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

/** 单张照片描述的字符上限（FR-DESC-01） */
export const DESCRIPTION_MAX_CHARS = 2000

/** 描述字数接近上限时改为显示剩余字数（FR-DESC-01：2000 字上限，1800 起提示） */
export const DESCRIPTION_WARN_CHARS = 1800

/**
 * 排版度量（总体设计稿 §4.2 按字计、§4.4 容量公式）的唯一数值来源。
 * `cjkWeight` / `latinWeight`：一个"字"的折算权重，用于文字分档与容量比较；
 * `packingFactor`：容量公式的松紧系数，给断行、标点挤压和行首行尾禁则留出余量；
 * `capacityCheckFactor`：模板自检上限，声明的 `capacity` 超过公式值乘它就拒绝加载模板。
 */
export const TEXT_METRICS = {
  cjkWeight: 1,
  latinWeight: 0.55,
  packingFactor: 0.92,
  capacityCheckFactor: 0.95
} as const

/**
 * 文字溢出降级链的实现数值（总体设计稿 §4.3）。
 * `shrinkStepMm`：逐级缩字号的步长；`minSizeMm`：模板未声明下限时的正文最小字号。
 * 策略与用户可见行为由 `FR-LAYOUT-06` 承载，这里只有实现口径。
 */
export const TEXT_OVERFLOW = { shrinkStepMm: 0.5, minSizeMm: 3.0 } as const

/**
 * 版面字体白名单（AGENTS.md §3.9、总体设计稿 §4.5）：**内置**且**可嵌入可再分发**的家族名。
 * 家族名刻意与源字体不同名：子集化是对源字体的修改，OFL 的保留字体名不得沿用到修改版；
 * 且不同名可确保本机装了同款字体时也不会被系统字体静默替换，缺字只能显式回落。
 * 新增家族必须同时补上随包资产与许可证，模板 schema 直接以本表为枚举。
 */
export const LAYOUT_FONT_FAMILIES = ['PZ Serif'] as const
export type LayoutFontFamily = (typeof LAYOUT_FONT_FAMILIES)[number]

/**
 * 应用自带资源的目录（相对应用根）与其中的子目录名（AGENTS.md §8.4：模板与字体禁止散落到 `src/`）。
 * 渲染进程取用写法固定为 `pzfile://app/<APP_RESOURCES_DIR>/<子目录>/<文件>`，
 * 主进程侧的绝对路径由 `src/main/appResources` 拼接，两处都从这里派生（SSOT）。
 */
export const APP_RESOURCES_DIR = 'resources'
export const APP_ASSET_DIRS = { templates: 'templates', fonts: 'fonts' } as const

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
 * 而不是让人以为文件坏了。HEIC 的解码链路已实现并用真机样本验证过，
 * 因缺 4 类边界样本验收而暂不开放，见总体设计稿 §10.1 挂账 T3-HEIC。
 */
export const IMAGE_FORMAT_ADMISSION = {
  jpeg: { allowed: true },
  png: { allowed: true },
  webp: { allowed: true },
  heic: { allowed: false, reason: 'HEIC 暂不开放导入，可先在手机或系统照片里转成 JPG 再导入' }
} as const satisfies Record<keyof typeof IMAGE_FORMAT_EXTENSIONS, { allowed: boolean; reason?: string }>

/** 缩略图档（总体设计稿 §5）：列表与网格只用它，界面任何地方不加载原图 */
export const THUMBNAIL = { longEdgePx: 400, quality: 78 } as const

/**
 * 预览档（总体设计稿 §5）：版面预览专用，长边 1600px。
 * 打开项目后按需补齐（`preview:ensure`），缺失不阻塞主流程（AGENTS.md §5.5）。
 */
export const PREVIEW_DERIVED = { longEdgePx: 1600, quality: 82 } as const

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
 * 文件名排序的折叠 locale（需求文档 FR-ORDER-02）。首版界面只有中文一种，
 * 等 FR-SET-04 落地方言再改成跟随设置，不散落字符串。
 */
export const NAME_SORT_LOCALE = 'zh-Hans-CN'

/**
 * 照片列表的行几何（需求文档 FR-PHOTO-02）：虚拟滚动要求行高固定，所以这个数值由界面侧
 * 唯一持有并直接写进行内样式，CSS 里不再重复一遍，避免两处真值漂移。
 */
export const PHOTO_LIST = {
  rowHeightPx: 68,
  thumbEdgePx: 52,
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

export const PAGE_SIZE_KEYS = ['A4-portrait', 'A4-landscape'] as const
export type PageSizeKey = (typeof PAGE_SIZE_KEYS)[number]

export const PAGE_SIZES: Record<PageSizeKey, { widthMm: number; heightMm: number }> = {
  'A4-portrait': PAGE_A4,
  'A4-landscape': { widthMm: PAGE_A4.heightMm, heightMm: PAGE_A4.widthMm }
}
