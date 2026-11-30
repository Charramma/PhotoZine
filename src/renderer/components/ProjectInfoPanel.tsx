import { useCallback, useEffect, useState } from 'react'
import { PAGE_MARGINS, PROJECT_NAME_MAX_LENGTH } from '@shared/domain/constants'
import { displayArea, pageFrame } from '@shared/domain/page/geometry'
import type { PageMargins } from '@shared/domain/project/schema'
import { runApplyLayoutSettings, runSetProjectInfo } from '../store/documentCommands'
import { useProjectSession } from '../store/projectSession'
import styles from './ProjectInfoPanel.module.css'

/**
 * 信息区默认内容（FR-PROJ-06、FR-LAYOUT-01/04）：项目名、副标题，以及页面设置。
 *
 * 页面设置是**项目级唯一**的：朝向（A4 纵向/横向）、显示区四边距与页码开关，所有页面共用。
 * 输入框先落草稿，失焦或回车才提交 —— 每次按键都入撤销栈会把"改名/改边距"拆成几十步。
 * 写入仍只经 `documentCommands`，所以任何改动都能 Ctrl+Z 回退。
 */
export function ProjectInfoPanel() {
  const session = useProjectSession((state) => state.session)
  const document = session?.document
  const meta = document?.meta
  const layout = document?.layout
  const writable = session !== null && session.readOnlyReason === null

  const [name, setName] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [margins, setMargins] = useState<PageMargins>({ top: 15, right: 15, bottom: 15, left: 15 })
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setName(meta?.name ?? '')
    setSubtitle(meta?.subtitle ?? '')
  }, [meta?.name, meta?.subtitle])

  useEffect(() => {
    if (layout !== undefined) setMargins(layout.marginsMm)
  }, [layout])

  const commitInfo = useCallback((patch: { name?: string; subtitle?: string }): void => {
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

  const commitMargin = useCallback(
    (side: keyof PageMargins): void => {
      const current = useProjectSession.getState().session?.document.layout.marginsMm
      if (current === undefined) return
      if (current[side] === margins[side]) return
      runApplyLayoutSettings({ marginsMm: { [side]: margins[side] } })
      const next = useProjectSession.getState().session?.document.layout.marginsMm
      if (next !== undefined) setMargins(next)
    },
    [margins]
  )

  if (session === null) {
    return (
      <section className={styles.panel} data-smoke="project-info">
        <h2 className={styles.title}>项目</h2>
        <p className={styles.muted}>打开项目后可填写项目名、副标题与页面设置</p>
      </section>
    )
  }

  const frame = pageFrame(layout?.orientation ?? 'portrait')
  const area = displayArea(layout ?? { orientation: 'portrait', marginsMm: margins })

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
            if (name !== (meta?.name ?? '')) commitInfo({ name })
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
          placeholder="写入 PDF 元数据"
          onChange={(event) => setSubtitle(event.target.value)}
          onBlur={() => {
            if (subtitle !== (meta?.subtitle ?? '')) commitInfo({ subtitle })
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
          data-smoke="project-subtitle-input"
        />
      </label>

      <h2 className={styles.title}>页面设置</h2>

      <label className={styles.field}>
        <span>纸张方向</span>
        <select
          value={layout?.orientation ?? 'portrait'}
          disabled={!writable}
          onChange={(event) =>
            runApplyLayoutSettings({ orientation: event.target.value as 'portrait' | 'landscape' })
          }
          data-smoke="project-orientation"
        >
          <option value="portrait">A4 纵向</option>
          <option value="landscape">A4 横向</option>
        </select>
      </label>

      <div className={styles.margins} role="group" aria-label="显示区边距">
        {(
          [
            ['top', '上'],
            ['right', '右'],
            ['bottom', '下'],
            ['left', '左']
          ] as const
        ).map(([side, label]) => (
          <label key={side} className={styles.marginField}>
            <span>{label}</span>
            <input
              type="number"
              min={PAGE_MARGINS.minMm}
              max={PAGE_MARGINS.maxMm}
              step={1}
              value={margins[side]}
              disabled={!writable}
              onChange={(event) =>
                setMargins((previous) => ({ ...previous, [side]: Number(event.target.value) }))
              }
              onBlur={() => commitMargin(side)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
              data-smoke={`project-margin-${side}`}
            />
            <em>mm</em>
          </label>
        ))}
      </div>
      <p className={styles.muted} data-smoke="project-display-area">
        {`A4 ${frame.widthMm} × ${frame.heightMm}mm · 显示区 ${Math.round(area.w)} × ${Math.round(area.h)}mm`}
      </p>

      <label className={styles.check}>
        <input
          type="checkbox"
          checked={layout?.showPageNumbers ?? true}
          disabled={!writable}
          onChange={(event) => runApplyLayoutSettings({ showPageNumbers: event.target.checked })}
          data-smoke="project-page-numbers"
        />
        显示页码
      </label>

      {error !== null && (
        <p className={styles.error} role="alert" data-smoke="project-info-error">
          {error}
        </p>
      )}
    </section>
  )
}
