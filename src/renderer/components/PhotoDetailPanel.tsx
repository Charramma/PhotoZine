import { useCallback, useEffect, useMemo, useState } from 'react'
import { PHOTO_NAME_MAX_LENGTH } from '@shared/domain/constants'
import { userReason } from '@shared/domain/userError'
import { revealPhoto } from '../api/photo'
import { runRenamePhoto, runSetProjectInfo } from '../store/documentCommands'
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

/** 重命名只编辑主名：扩展名跟着照片走，不给人改（改了就与解码格式对不上） */
function stemOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot) : ''
}

/**
 * 照片详情（FR-PHOTO-04）：元数据只读展示，文件名可直接改，并提供"在文件管理器中显示"。
 * GPS 在导入时就被剥离（总体设计稿 §3），这里如实说明"未记录"，不给出误导性的空字段。
 *
 * 改名走 `runRenamePhoto`（唯一写入口）：输入框先落草稿，失焦或回车才提交 ——
 * 每次按键都入撤销栈会把一次改名拆成几十步（与项目名的交互保持一致）。
 */
export function PhotoDetailPanel() {
  const session = useProjectSession((state) => state.session)
  const selectedId = useEditorUi((state) => state.selectedPhotoId)
  const photo = useMemo(
    () => session?.document.photos.find((candidate) => candidate.id === selectedId) ?? null,
    [session, selectedId]
  )
  const writable = session !== null && session.readOnlyReason === null
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)

  // 选中的照片或它的名字变了（提交、撤销、换图）就把草稿对齐到文档真值。
  // 依赖只取这两个标量：文档任何时候都可能被别的面板改动，按对象引用对齐会打断正在输入的名字。
  const selectedPhotoId = photo?.id ?? null
  const selectedFileName = photo?.fileName ?? null
  useEffect(() => {
    setNameDraft(selectedFileName === null ? '' : stemOf(selectedFileName))
    setRenameError(null)
  }, [selectedPhotoId, selectedFileName])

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

  const commitName = useCallback((): void => {
    if (photo === null) return
    const outcome = runRenamePhoto(photo.id, nameDraft)
    if (outcome.kind !== 'refused') {
      setRenameError(null)
      return
    }
    setRenameError(outcome.reason)
    setNameDraft(stemOf(photo.fileName))
  }, [photo, nameDraft])

  /**
   * 封面（FR-PHOTO-05）：设为封面后这张照片既上第 1 页（文字是项目名与副标题），
   * 也仍留在它自己那一页（文字是它的描述）—— 所以"设为封面"不会把描述藏起来。
   */
  const isCover = photo !== null && session?.document.meta.coverPhotoId === photo.id
  const toggleCover = useCallback((): void => {
    if (photo === null) return
    setError(null)
    setNotice(null)
    const outcome = runSetProjectInfo({ coverPhotoId: isCover ? null : photo.id })
    if (outcome.kind === 'refused') {
      setError(outcome.reason)
      return
    }
    if (outcome.kind === 'applied') {
      setNotice(isCover ? '已取消封面，改回用第一张照片' : '已设为封面；它仍会出现在自己那一页')
    }
  }, [photo, isCover])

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
          <dd className={styles.fileName}>
            <input
              type="text"
              className={styles.nameInput}
              value={nameDraft}
              maxLength={PHOTO_NAME_MAX_LENGTH}
              disabled={!writable}
              aria-label="照片文件名"
              onChange={(event) => {
                setNameDraft(event.target.value)
                setRenameError(null)
              }}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
                if (event.key === 'Escape') {
                  setNameDraft(stemOf(photo.fileName))
                  setRenameError(null)
                  event.currentTarget.blur()
                }
              }}
              data-smoke="photo-name-input"
            />
            <span className={styles.extension}>{extensionOf(photo.fileName)}</span>
            {renameError !== null && (
              <span className={styles.fieldError} role="alert" data-smoke="photo-name-error">
                {renameError}
              </span>
            )}
          </dd>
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

      <div className={styles.coverRow}>
        <button
          type="button"
          className={isCover ? `${styles.coverButton} ${styles.coverOn}` : styles.coverButton}
          aria-pressed={isCover}
          disabled={!writable}
          onClick={toggleCover}
          title={
            isCover
              ? '这张照片现在是封面；点一下改回用第一张照片当封面'
              : '把它作为封面：封面页显示项目名与副标题，它自己那一页仍显示描述'
          }
          data-smoke="photo-cover-toggle"
        >
          {isCover ? '封面照片' : '设为封面'}
        </button>
        <span className={styles.coverHint}>
          {isCover ? '封面页用这张，正文里仍保留它自己那一页' : '封面页用它，正文里仍保留它自己那一页'}
        </span>
      </div>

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
