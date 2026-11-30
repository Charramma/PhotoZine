import { useEffect, useRef, useState } from 'react'
import { DERIVED_TIERS, type ProjectDir } from '@shared/domain/constants'
import { pageFrame } from '@shared/domain/page/geometry'
import type { ProjectDocument } from '@shared/domain/project/schema'
import { userReason } from '@shared/domain/userError'
import { FreePage, MagazineFonts } from '@shared/magazine'
import { reportPrintReady, takePrintSnapshot } from '../api/print'

interface Loaded {
  document: ProjectDocument
  imageDir: ProjectDir
}

/**
 * 打印入口：把注入的**文档快照 + 派生档**渲染成可打印的版面（总体设计稿 §2 规则 2、§6）。
 * 这里没有任何编辑器 UI，`.pz-editor-only` 由 `print.css` 在打印媒体下强制隐藏（AGENTS.md §3.7）。
 *
 * 版面取哪一档由发起方决定（预览取 preview，导出取 print，§6 第 2 步生成）；
 * 三档都是已摆正的派生图，版面几何不因此改变（AGENTS.md §6.3）。
 */
export function PrintDocument() {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const pagesRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    void (async () => {
      const snapshot = await takePrintSnapshot()
      if (!active) return
      if (snapshot === null) {
        setFailure('没有待渲染的版面输入：打印窗口被重载过，请重新发起打印')
        return
      }
      setLoaded({ document: snapshot.document, imageDir: DERIVED_TIERS[snapshot.tier] })
    })().catch((error: unknown) => {
      if (active) setFailure(userReason(error))
    })
    return () => {
      active = false
    }
  }, [])

  // 就绪协议（§6 第 4 步）：字体与图片没等够就打印，会得到空白页或回落字体的 PDF
  useEffect(() => {
    const container = pagesRef.current
    if (loaded === null || container === null) return
    const pages = loaded.document.pages.length
    void settleForPrint(container).then(() => reportPrintReady(pages))
  }, [loaded])

  if (failure !== null) {
    return <div className="pz-editor-only">{failure}</div>
  }
  if (loaded === null) return <div ref={pagesRef} />

  const frame = pageFrame(loaded.document.layout.orientation)
  return (
    <>
      <style data-pz-page-size>{`@page { size: ${frame.widthMm}mm ${frame.heightMm}mm; margin: 0; }`}</style>
      <MagazineFonts />
      <div ref={pagesRef}>
        {loaded.document.pages.map((page, index) => (
          <FreePage
            key={page.id}
            document={loaded.document}
            page={page}
            pageNumber={index + 1}
            imageDir={loaded.imageDir}
          />
        ))}
      </div>
    </>
  )
}

/** 图片解码失败（派生缓存被清理）不阻塞打印：它按 §5.5 属于可丢弃状态，版面留空框而不是破图 */
async function settleForPrint(container: HTMLElement): Promise<void> {
  await document.fonts.ready
  await Promise.all(
    Array.from(container.querySelectorAll('img')).map(async (image) => {
      try {
        await image.decode()
      } catch {
        // 取不到图的位置仍然占着它的 mm 矩形，页数与版面几何不受影响
      }
    })
  )
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve())
    })
  })
}
