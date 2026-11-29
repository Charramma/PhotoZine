import { useCallback, useMemo, useState } from 'react'
import { userReason } from '@shared/domain/userError'
import { revealPhoto } from '../api/photo'
import { useEditorUi } from '../store/editorUi'
import { useProjectSession } from '../store/projectSession'
import styles from './PhotoDetailPanel.module.css'

const TIME_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const mb = bytes / 1024 ** 2
  return mb < 1024 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(2)} GB`
}

/**
 * 照片详情（FR-PHOTO-04）：只读展示所选照片的元数据，并提供"在文件管理器中显示"。
 * GPS 在导入时就被剥离（总体设计稿 §3），这里如实说明"未记录"，不给出误导性的空字段。
 */
export function PhotoDetailPanel() {
  const session = useProjectSession((state) => state.session)
  const selectedId = useEditorUi((state) => state.selectedPhotoId)
  const photo = useMemo(
    () => session?.document.photos.find((candidate) => candidate.id === selectedId) ?? null,
    [session, selectedId]
  )
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const reveal = useCallback(async (): Promise<void> => {
    const root = session?.root
    if (root === undefined || photo === null) return
    setError(null)
    setNotice(null)
    try {
      const outcome = await revealPhoto(root, photo.fileName)
      if (outcome.revealed) setNotice('已在文件管理器中定位项目内的照片拷贝')
      else setError(outcome.reason ?? '无法在文件管理器中定位这张照片')
    } catch (failure) {
      setError(userReason(failure))
    }
  }, [photo, session?.root])

  if (photo === null) {
    return (
      <section className={styles.panel} data-smoke="photo-detail">
        <h2 className={styles.title}>照片详情</h2>
        <p className={styles.muted}>在左侧列表里选一张照片</p>
      </section>
    )
  }

  return (
    <section className={styles.panel} data-smoke="photo-detail">
      <h2 className={styles.title}>照片详情</h2>
      <dl className={styles.kv}>
        <div>
          <dt>文件名</dt>
          <dd title={photo.fileName}>{photo.fileName}</dd>
        </div>
        <div>
          <dt>显示尺寸</dt>
          <dd>{`${photo.displayWidth} × ${photo.displayHeight}`}</dd>
        </div>
        <div>
          <dt>编码尺寸</dt>
          <dd>{`${photo.encodedWidth} × ${photo.encodedHeight}`}</dd>
        </div>
        <div>
          <dt>大小</dt>
          <dd>{formatBytes(photo.bytes)}</dd>
        </div>
        <div>
          <dt>拍摄时间</dt>
          <dd>{photo.takenAt === null ? '未记录' : TIME_FORMAT.format(new Date(photo.takenAt))}</dd>
        </div>
        <div>
          <dt>相机</dt>
          <dd>{photo.camera ?? '未记录'}</dd>
        </div>
        <div>
          <dt>GPS</dt>
          <dd>未记录（导入时已剥离）</dd>
        </div>
        <div>
          <dt>哈希</dt>
          <dd className={styles.mono} title={photo.hash}>
            {photo.hash.slice(0, 16)}…
          </dd>
        </div>
      </dl>

      <button type="button" onClick={() => void reveal()} data-smoke="photo-reveal">
        在文件管理器中显示
      </button>

      {notice !== null && <p className={styles.notice}>{notice}</p>}
      {error !== null && (
        <p className={styles.error} role="alert" data-smoke="photo-detail-error">
          {error}
        </p>
      )}
    </section>
  )
}
