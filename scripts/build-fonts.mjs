/**
 * 版面字体子集构建（总体设计稿 §4.5、AGENTS.md §3.9 与 §8.4）。
 *
 * 源字体是 **Noto Serif CJK SC（思源宋体简体中文）的静态字重 Regular / Bold**，
 * OFL 1.1 许可，可嵌入、可再分发。源字体体积（每档 11–12MB）与"版面只需要常用字"这两件事
 * 都不允许把整字体塞进产品，所以构建期做子集，**只把 woff2 子集入库随包发布**。
 *
 * 家族名刻意改成 `PZ Serif`：OFL 的保留字体名（Noto）不得沿用到修改版本，
 * 而且换一个不与系统字体同名的家族，本机装了同款字体时也不会被静默替换 ——
 * 缺字必须显式回落，才能被下面的覆盖门禁和导出侧的字体清单校验发现。
 *
 * 三条门禁，任一不过就不产出：
 * 1. 源字体必须覆盖样本字符集（覆盖不到的字符在这里就报出来，不留到打印店发现）
 * 2. 子集必须覆盖同一份样本字符集（子集过程丢字属于工具 bug，必须让它失败）
 * 3. 产物必须是**静态字重**（可变字体在 printToPDF 下的嵌入与体积不可控，实测见 §4.5）
 *
 * 源字体缓存在工作区之外，仓库里只留有许可证与子集产物。
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { create as createFont } from 'fontkit'
import subsetFont from 'subset-font'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const OUTPUT_DIR = path.join(REPO_ROOT, 'resources', 'fonts')
const CACHE_DIR = path.join(tmpdir(), 'pz-font-src')

/** 源字体与许可证的出处：官方仓库里的静态实例，不取可变字体。
 *  `weight` 与 `sourceSuffix` 成对声明，字重身份由源字体的 PostScript 名把住 ——
 *  配错一档（把 Bold 的文件标成 400）在预览里看不出来，只会在 PDF 里变成合成粗体 */
const SOURCE_BASE = 'https://raw.githubusercontent.com/googlefonts/noto-cjk/main/Serif'
const SOURCES = [
  {
    family: 'PZ Serif',
    weight: 400,
    file: 'SubsetOTF/SC/NotoSerifSC-Regular.otf',
    sourceSuffix: 'NotoSerifSC-Regular',
    output: 'pz-serif-400.woff2'
  },
  {
    family: 'PZ Serif',
    weight: 700,
    file: 'SubsetOTF/SC/NotoSerifSC-Bold.otf',
    sourceSuffix: 'NotoSerifSC-Bold',
    output: 'pz-serif-700.woff2'
  }
]
const LICENSE_URL = `${SOURCE_BASE}/LICENSE`

/**
 * 样本字符集（子集要保住的用字范围）：GB2312 全量 + ASCII + 中文标点与全角形式 + 常用排版符号。
 * GB2312 按区位的双字节网格枚举，不另存一份字符清单（AGENTS.md §2.2）。
 *
 * 第 89–94 区是 GB2312 的自用区，码位落在 PUA（U+E000–U+F8FF）：它们的字形由制表者自定，
 * 任何字体都不该被要求"覆盖"它，也不会有版面用它，所以排除在承诺之外。
 */
function sampleCharacters() {
  const chars = new Set()
  const add = (code) => {
    const isPrivateUse = code >= 0xe000 && code <= 0xf8ff
    if (code >= 0x20 && !isPrivateUse) chars.add(String.fromCodePoint(code))
  }
  const gbk = new TextDecoder('gbk', { fatal: false })
  for (let lead = 0xa1; lead <= 0xf7; lead += 1) {
    for (let trail = 0xa1; trail <= 0xfe; trail += 1) {
      const decoded = gbk.decode(new Uint8Array([lead, trail]))
      if (decoded.length === 1 && decoded !== '\ufffd') add(decoded.codePointAt(0))
    }
  }
  for (let code = 0x20; code <= 0x7e; code += 1) add(code)
  for (let code = 0xa0; code <= 0xff; code += 1) add(code)
  const ranges = [
    [0x152, 0x153],
    [0x2013, 0x2014],
    [0x2018, 0x201a],
    [0x201c, 0x201d],
    [0x2020, 0x2022],
    [0x2026, 0x2026],
    [0x2030, 0x2030],
    [0x2039, 0x203a],
    [0x2103, 0x2103],
    [0x2116, 0x2116],
    [0x2160, 0x216b],
    [0x2190, 0x2193],
    [0x2500, 0x257f],
    [0x3000, 0x303f],
    [0xff01, 0xff60],
    [0xffe0, 0xffe4]
  ]
  for (const [from, to] of ranges) for (let code = from; code <= to; code += 1) add(code)
  return [...chars].sort((a, b) => a.codePointAt(0) - b.codePointAt(0))
}

async function fetchToCache(url, file) {
  const existing = await stat(file).catch(() => null)
  if (existing !== null && existing.size > 0) return existing.size
  const response = await fetch(url)
  if (!response.ok) throw new Error(`取不到 ${url}：HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  await writeFile(file, bytes)
  return bytes.length
}

/** 覆盖判定：字体 cmap 里有没有这个码位的字形（已排除 .notdef） */
function missingFrom(font, characters) {
  const missing = []
  for (const char of characters) {
    if (!font.hasGlyphForCodePoint(char.codePointAt(0))) missing.push(char)
  }
  return missing
}

/**
 * 静态字重门禁：版面只允许单字重实例，可变字体一律拒绝。
 * 注：CFF/WOFF2 子集在 Chromium 的 `printToPDF` 下本来就写成 Type3（字形在 `CharProcs` 里，
 * 仍是自包含嵌入），这与"可变字体体积与字形表现不可控"是两件事，别混为一谈（§4.5、§6）。
 */
function assertStaticInstance(font, label) {
  if (font.variableFonts?.length > 0) {
    throw new Error(`${label} 是可变字体：版面只允许静态实例（§4.5）`)
  }
}

/**
 * 子集选项（实测决定，见总体设计稿 §4.5）：
 * - `noLayoutClosure`：默认会沿 GSUB/GPOS 做字形闭包，思源宋体 Bold 在 7771 字的样本集上
 *   直接把 harfbuzz 的 wasm 堆撑爆（`hb_subset_or_fail` 返回 0，原生 hb-subset 同样 OOM）。
 *   关掉闭包后布局表按保留下来的字形集裁剪，产物合法、体积可预期；
 *   代价是连字与字距类替换的目标字形不再保留（`fi` 连字这类拉丁细节因此不生效）。
 * - `noHinting`：CFF 提示指令 Chromium 的栅格化路径本就不用于屏幕，PDF 里走矢量轮廓，
 *   去掉它再省 20% 体积。
 * 两个档位必须用同一组选项：一档有替换、一档没有，同一句话在粗体与常规之间会跳字距。
 */
const SUBSET_OPTIONS = { targetFormat: 'woff2', noLayoutClosure: true, noHinting: true }

async function main() {
  await mkdir(CACHE_DIR, { recursive: true })
  await mkdir(OUTPUT_DIR, { recursive: true })

  const characters = sampleCharacters()
  const text = characters.join('')
  console.log(`样本字符集：${characters.length} 个码位（GB2312 全量 + ASCII + 中文标点与全角形式）`)

  for (const source of SOURCES) {
    const cacheFile = path.join(CACHE_DIR, path.basename(source.file))
    const cached = await fetchToCache(`${SOURCE_BASE}/${source.file}`, cacheFile)
    const sourceBuffer = await readFile(cacheFile)
    const original = createFont(sourceBuffer)
    assertStaticInstance(original, `源字体 ${source.file}`)
    // 字重身份在源字体这一关把住：文件与档位配错在预览里看不出来，只会在 PDF 里变成合成粗体
    if (original.postscriptName !== source.sourceSuffix) {
      throw new Error(`源字体 ${source.file} 的 PostScript 名是「${original.postscriptName}」，与声明的 ${source.sourceSuffix} 不符`)
    }

    const sourceMissing = missingFrom(original, characters)
    if (sourceMissing.length > 0) {
      throw new Error(
        `源字体 ${source.file} 覆盖不了样本字符集，缺 ${sourceMissing.length} 个：${sourceMissing.slice(0, 20).join('')}`
      )
    }

    const subset = await subsetFont(sourceBuffer, text, SUBSET_OPTIONS)
    const subsetted = createFont(Buffer.from(subset))
    assertStaticInstance(subsetted, `子集 ${source.output}`)
    const subsetMissing = missingFrom(subsetted, characters)
    if (subsetMissing.length > 0) {
      throw new Error(`子集 ${source.output} 丢了 ${subsetMissing.length} 个字：${subsetMissing.slice(0, 20).join('')}`)
    }

    const output = path.join(OUTPUT_DIR, source.output)
    await writeFile(output, subset)
    console.log(
      `${source.output}：${source.family} ${source.weight} · ${(subset.length / 1024).toFixed(0)}KB（源字体 ${(cached / 1024 / 1024).toFixed(1)}MB）`
    )
  }

  const licenseFile = path.join(OUTPUT_DIR, 'OFL.txt')
  await fetchToCache(LICENSE_URL, licenseFile)
  console.log(`许可证：${path.relative(REPO_ROOT, licenseFile)}（OFL 1.1，随包发布）`)
}

await main()
