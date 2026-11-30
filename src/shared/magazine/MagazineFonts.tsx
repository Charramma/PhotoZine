import { APP_RESOURCES_DIR, PZFILE_ROOT_APP } from '@shared/domain/constants'
import { PAGE_FONTS } from '@shared/domain/page/fonts'
import { pzfileUrl } from '@shared/fs/pzfileUrl'

/**
 * 版面字体的 `@font-face`（总体设计稿 §4.5）：家族名只来自内置白名单，
 * 字形来自随包的**静态字重** woff2 子集，许可证随包发布（`resources/fonts/OFL.txt`）。
 *
 * 走 `pzfile://app/…` 而不是 `file://`（AGENTS.md §3.3）；`font-display: block` 让文字在字体
 * 就绪前保持不可见，配合打印入口等待 `document.fonts.ready`，避免“预览用了系统字体、
 * PDF 里才发现回落”的静默替换。
 */
export function MagazineFonts() {
  const rules: string[] = []
  for (const font of PAGE_FONTS) {
    const url = pzfileUrl(PZFILE_ROOT_APP, `${APP_RESOURCES_DIR}/${font.file}`)
    if (url === null) continue
    rules.push(
      `@font-face{font-family:"${font.family}";src:url("${url}") format("woff2");` +
        `font-weight:${font.weight};font-style:${font.style};font-display:block;}`
    )
  }
  return <style data-pz-fonts={rules.length}>{rules.join('\n')}</style>
}
