import { useCallback, useEffect, useState } from 'react'
import { PROJECT_NAME_MAX_LENGTH } from '@shared/domain/constants'
import { runSetProjectInfo } from '../store/documentCommands'
import { useProjectSession } from '../store/projectSession'
import styles from './ProjectInfoPanel.module.css'

/**
 * 项目信息（FR-PROJ-06 的 P0 子集）：项目名、副标题、封面照片。
 * 输入框先落草稿，失焦或回车才提交 —— 每次按键都入撤销栈会把"改名"拆成几十步。
 * 写入仍只经 `documentCommands`，所以改名前后的状态都能 Ctrl+Z 回退。
 */
export function ProjectInfoPanel() {
  const session = useProjectSession((state) => state.session)
  const document = session?.document
  const meta = document?.meta
  const photos = document?.photos
  const writable = session !== null && session.readOnlyReason === null

  const [name, setName] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [error, setError] = useState<string | null>(null)

  // 文档变了就对齐草稿：撤销、打开另一个项目都走同一条路
  useEffect(() => {
    setName(meta?.name ?? '')
    setSubtitle(meta?.subtitle ?? '')
  }, [meta?.name, meta?.subtitle])

  const commit = useCallback((patch: { name?: string; subtitle?: string; coverPhotoId?: string | null }): void => {
    const outcome = runSetProjectInfo(patch)
    if (outcome.kind === 'refused') {
      setError(outcome.reason)
      return
    }
    setError(null)
    const current = useProjectSession.getState().session?.document.meta
    setName(current?.name ?? '')
    setSubtitle(current?.subtitle ?? '')
  }, [])

  if (session === null) {
    return (
      <section className={styles.panel} data-smoke="project-info">
        <h2 className={styles.title}>项目</h2>
        <p className={styles.muted}>打开项目后可填写项目名、副标题与封面</p>
      </section>
    )
  }

  return (
    <section className={styles.panel} data-smoke="project-info">
      <h2 className={styles.title}>项目</h2>

      <label className={styles.field}>
        <span>项目名</span>
        <input
          type="text"
          value={name}
          maxLength={PROJECT_NAME_MAX_LENGTH}
          disabled={!writable}
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
          onBlur={() => {
            if (name !== (meta?.name ?? '')) commit({ name })
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
          data-smoke="project-name-input"
        />
      </label>

      <label className={styles.field}>
        <span>副标题</span>
        <input
          type="text"
          value={subtitle}
          disabled={!writable}
          placeholder="出现在封面与 PDF 元数据里"
          onChange={(event) => setSubtitle(event.target.value)}
          onBlur={() => {
            if (subtitle !== (meta?.subtitle ?? '')) commit({ subtitle })
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
          data-smoke="project-subtitle-input"
        />
      </label>

      <label className={styles.field}>
        <span>封面照片</span>
        <select
          value={meta?.coverPhotoId ?? ''}
          disabled={!writable || photos === undefined || photos.length === 0}
          onChange={(event) => commit({ coverPhotoId: event.target.value === '' ? null : event.target.value })}
          data-smoke="project-cover"
        >
          <option value="">自动（第一张照片）</option>
          {(photos ?? []).map((photo) => (
            <option key={photo.id} value={photo.id}>
              {photo.fileName}
            </option>
          ))}
        </select>
      </label>

      {photos !== undefined && photos.length === 0 && <p className={styles.muted}>导入照片后可以指定封面</p>}

      {error !== null && (
        <p className={styles.error} role="alert" data-smoke="project-info-error">
          {error}
        </p>
      )}
    </section>
  )
}
