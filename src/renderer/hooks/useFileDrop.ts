import { useEffect, useState } from 'react'
import { filePathOf } from '../api/photo'

/**
 * 窗口级文件拖放（需求文档 FR-PHOTO-01）：只要指针带着文件进入窗口，在哪松手都能接住。
 *
 * 拖放只在 `.drop` 那一小块上生效的话，用户把文件拖到照片列表或预览区就会看到禁止光标、
 * 松手什么也不发生（旧实现的真实症状），所以监听挂在 window 上，界面只需要负责画提示。
 * 只认 `Files` 类型：编辑器内部的排序拖拽与文本拖拽不受影响。
 *
 * 返回"指针上是否挂着文件"，供调用方渲染落点提示。
 */
export function useFileDrop(onFiles: (paths: string[]) => void, enabled: boolean): boolean {
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (!enabled) return

    // dragenter 会随指针进入每个子元素再触发一次，用计数抵消对应的 dragleave，避免提示闪烁
    let depth = 0

    /** 只接管文件拖拽；其余拖拽交回浏览器默认行为 */
    const fileTransfer = (event: DragEvent): DataTransfer | null => {
      const transfer = event.dataTransfer
      if (transfer === null || !transfer.types.includes('Files')) return null
      return transfer
    }

    const onDragEnter = (event: DragEvent): void => {
      if (fileTransfer(event) === null) return
      event.preventDefault()
      depth += 1
      setDragging(true)
    }

    const onDragOver = (event: DragEvent): void => {
      const transfer = fileTransfer(event)
      if (transfer === null) return
      // 不拦截 dragover 就既没有"可放下"光标，也永远收不到 drop
      event.preventDefault()
      transfer.dropEffect = 'copy'
    }

    const onDragLeave = (): void => {
      if (depth === 0) return
      depth -= 1
      if (depth === 0) setDragging(false)
    }

    const onDrop = (event: DragEvent): void => {
      const transfer = fileTransfer(event)
      if (transfer === null) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      const paths = [...transfer.files].map(filePathOf).filter((path): path is string => path !== null)
      if (paths.length > 0) onFiles(paths)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
      setDragging(false)
    }
  }, [enabled, onFiles])

  return dragging
}
