import { useCallback, useEffect, useRef, useState } from 'react'
import { PHOTO_NAME_MAX_LENGTH } from '@shared/domain/constants'
import { shootingInfoText } from '@shared/domain/photo/shootingInfo'
import { userReason } from '@shared/domain/userError'
import type { PhotoItem } from '@shared/domain/project/schema'
import { revealPhoto } from '../api/photo'
import { runAddDescriptionElement, runRenamePhoto } from '../store/documentCommands'
import { useProjectSession } from '../store/projectSession'
import { DescriptionEditor } from './DescriptionEditor'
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
 * 照片详情（FR-PHOTO-04）：信息区在选中素材照片时**只**显示这一块。
 * 元数据只读展示，文件名可直接改，并提供"在文件管理器中显示"。
 * GPS 在导入时就被剥离（总体设计稿 §3），这里如实说明"未记录"。
 *
 * 改名走 `runRenamePhoto`（唯一写入口）：输入框先落草稿，失焦或回车才提交 ——
 * 每次按键都入撤销栈会把一次改名拆成几十步。
 */
export function PhotoDetailPanel({ photo }: { photo: PhotoItem }) {
  const session = useProjectSession((state) => state.session)
  const writable = session !== null && session.readOnlyReason === null
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  /**
   * Esc 放弃编辑时置位：紧接着的 blur 不能再提交草稿。
   * 只改 state 不够 —— onBlur 闭包读到的仍是本次按键之前的那份草稿。
   */
  const skipCommitRef = useRef(false)

  // 选中的照片或它的名字变了（提交、撤销、换图）就把草稿对齐到文档真值
  useEffect(() => {
    setNameDraft(stemOf(photo.fileName))
    setRenameError(null)
  }, [photo.id, photo.fileName])

  const reveal = useCallback(async (): Promise<void> => {
    const root = session?.root
    if (root === undefined) return
    setError(null)
    setNotice(null)
    try {
      const outcome = await revealPhoto(root, photo.fileName)
      if (outcome.revealed) setNotice('已在文件管理器中定位项目内的照片拷贝')
      else setError(outcome.reason ?? '无法在文件管理器中定位这张照片')
    } catch (failure) {
      setError(userReason(failure))
    }
  }, [photo.fileName, session?.root])

  const commitName = useCallback((): void => {
    if (skipCommitRef.current) {
      skipCommitRef.current = false
      return
    }
    const outcome = runRenamePhoto(photo.id, nameDraft)
    if (outcome.kind !== 'refused') {
      setRenameError(null)
      return
    }
    setRenameError(outcome.reason)
    setNameDraft(stemOf(photo.fileName))
  }, [nameDraft, photo.fileName, photo.id])

  const placements = (session?.document.pages ?? [])
    .map((page, index) => ({
      page,
      index,
      placed: page.elements.some((element) => element.kind === 'photo' && element.photoId === photo.id),
      described: page.elements.some((element) => element.kind === 'description' && element.photoId === photo.id)
    }))
    .filter((entry) => entry.placed)

  return (
    <div data-smoke="photo-detail">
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
                  skipCommitRef.current = true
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

      <section className={styles.description}>
        <h3 className={styles.sectionTitle}>描述</h3>
        <DescriptionEditor
          key={photo.id}
          photoId={photo.id}
          description={photo.description}
          shootingInfo={shootingInfoText(photo)}
          writable={writable}
        />
      </section>

      {placements.length > 0 && (
        <section className={styles.description}>
          <h3 className={styles.sectionTitle}>页面</h3>
          <ul className={styles.placements}>
            {placements.map((entry) => (
              <li key={entry.page.id} className={styles.placement}>
                <span>第 {entry.index + 1} 页</span>
                {entry.described ? (
                  <span className={styles.placementState}>已显示描述</span>
                ) : (
                  <button
                    type="button"
                    disabled={!writable}
                    onClick={() => runAddDescriptionElement(entry.page.id, photo.id)}
                    aria-label={`在第 ${entry.index + 1} 页补回描述`}
                    data-smoke="photo-add-description"
                  >
                    补回描述
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <button type="button" onClick={() => void reveal()} data-smoke="photo-reveal">
        在文件管理器中显示
      </button>

      {notice !== null && <p className={styles.notice}>{notice}</p>}
      {error !== null && (
        <p className={styles.error} role="alert" data-smoke="photo-detail-error">
          {error}
        </p>
      )}
    </div>
  )
}
