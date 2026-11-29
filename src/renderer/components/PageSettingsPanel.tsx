import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PageSizeKey } from '@shared/domain/constants'
import { userReason } from '@shared/domain/userError'
import type { TemplateSummary } from '@shared/ipc/contract'
import { getTemplate, listTemplates } from '../api/template'
import { useTemplate } from '../hooks/useTemplate'
import { runApplyPageSettings, runSetShowPageNumbers } from '../store/documentCommands'
import { useProjectSession } from '../store/projectSession'
import { ConfirmDialog } from './ConfirmDialog'
import { PatternScheme } from './PatternScheme'
import styles from './PageSettingsPanel.module.css'

/** 页面尺寸的中文写法只在这里出现，模板与常量仍只用稳定键（FR-LAYOUT-04） */
const PAGE_SIZE_LABELS: Record<PageSizeKey, string> = {
  'A4-portrait': 'A4 纵向',
  'A4-landscape': 'A4 横向'
}

/**
 * 页面设置（FR-LAYOUT-04）：模板、页面尺寸、是否显示页码。
 * 三项都只经 `documentCommands` 写入文档；模板或尺寸变更会重排未锁定页，
 * 因此先给一次确认，并如实说明锁定页会尽量保持原样、可 Ctrl+Z 撤销。
 */
export function PageSettingsPanel() {
  const session = useProjectSession((state) => state.session)
  const document = session?.document
  const writable = session !== null && session.readOnlyReason === null
  const hasSession = session !== null
  const layoutTemplateId = document?.layout.templateId
  const layoutPageSize = document?.layout.pageSize

  const [summaries, setSummaries] = useState<TemplateSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [draftTemplateId, setDraftTemplateId] = useState('')
  const [draftPageSize, setDraftPageSize] = useState<PageSizeKey>('A4-portrait')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  // 版式示意直接读草稿模板的版式几何（FR-LAYOUT-01）；没选模板时不发无意义的 IPC
  const { template: draftTemplate } = useTemplate(draftTemplateId === '' ? undefined : draftTemplateId)

  // 清单属于"随包资产"，与项目无关；有会话时取一次即可
  useEffect(() => {
    if (!hasSession) {
      setSummaries(null)
      return
    }
    let active = true
    void listTemplates()
      .then((list) => {
        if (active) {
          setSummaries(list)
          setError(null)
        }
      })
      .catch((failure: unknown) => {
        if (active) setError(userReason(failure))
      })
    return () => {
      active = false
    }
  }, [hasSession])

  // 文档变了就把草稿对齐到真值：撤销、打开另一个项目都走同一条路
  useEffect(() => {
    if (layoutTemplateId === undefined || layoutPageSize === undefined) return
    setDraftTemplateId(layoutTemplateId)
    setDraftPageSize(layoutPageSize)
  }, [layoutTemplateId, layoutPageSize])

  const draftSummary = useMemo(
    () => summaries?.find((candidate) => candidate.id === draftTemplateId),
    [summaries, draftTemplateId]
  )
  const sizes = useMemo(() => draftSummary?.pageSizes ?? [], [draftSummary])
  const patterns = useMemo(
    () => (draftTemplate?.patterns ?? []).filter((pattern) => pattern.pageSize === draftPageSize),
    [draftTemplate, draftPageSize]
  )

  // 换到不支持当前尺寸的模板时，落到它声明的第一个尺寸（与领域层的回落口径一致）
  useEffect(() => {
    if (sizes.length === 0 || sizes.includes(draftPageSize)) return
    const [first] = sizes
    if (first !== undefined) setDraftPageSize(first)
  }, [sizes, draftPageSize])

  const pending =
    document !== undefined &&
    (draftTemplateId !== document.layout.templateId || draftPageSize !== document.layout.pageSize)
  const lockedPages = document?.pages.filter((page) => page.locked).length ?? 0

  const apply = useCallback(async (): Promise<void> => {
    setConfirming(false)
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const template = await getTemplate(draftTemplateId)
      if (template === null) {
        setError(`模板「${draftTemplateId}」没有随包提供，无法切换`)
        return
      }
      const outcome = runApplyPageSettings({ templateId: draftTemplateId, pageSize: draftPageSize }, template)
      switch (outcome.kind) {
        case 'applied': {
          const parts = [`已排成 ${outcome.report.pages.length} 页`]
          if (outcome.releasedPages > 0) parts.push(`${outcome.releasedPages} 个锁定页没有对应版式，已解除锁定重排`)
          if (outcome.switchedPageSize !== null) {
            parts.push(`该模板不支持原尺寸，已改用 ${PAGE_SIZE_LABELS[outcome.switchedPageSize]}`)
          }
          setNotice(`${parts.join('，')}；可 Ctrl+Z 撤销`)
          break
        }
        case 'unchanged':
          setNotice('页面设置没有变化')
          break
        case 'refused':
          setError(outcome.reason)
          break
      }
    } catch (failure) {
      setError(userReason(failure))
    } finally {
      setBusy(false)
    }
  }, [draftPageSize, draftTemplateId])

  if (session === null) {
    return (
      <section className={styles.panel} data-smoke="page-settings-panel">
        <h2 className={styles.title}>页面</h2>
        <p className={styles.muted}>打开项目后可设置模板、页面尺寸与页码</p>
      </section>
    )
  }

  return (
    <section className={styles.panel} data-smoke="page-settings-panel">
      <h2 className={styles.title}>页面</h2>

      <label className={styles.field}>
        <span>模板</span>
        <select
          value={draftTemplateId}
          onChange={(event) => {
            setDraftTemplateId(event.target.value)
            setNotice(null)
            setError(null)
          }}
          disabled={!writable || busy || summaries === null}
          data-smoke="page-template"
        >
          {(summaries ?? []).map((candidate) => (
            <option key={candidate.id} value={candidate.id} disabled={candidate.pageSizes.length === 0}>
              {candidate.name}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.field}>
        <span>页面尺寸</span>
        <select
          value={draftPageSize}
          onChange={(event) => {
            setDraftPageSize(event.target.value as PageSizeKey)
            setNotice(null)
            setError(null)
          }}
          disabled={!writable || busy || sizes.length === 0}
          data-smoke="page-size"
        >
          {sizes.map((size) => (
            <option key={size} value={size}>
              {PAGE_SIZE_LABELS[size]}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.check}>
        <input
          type="checkbox"
          checked={document?.layout.showPageNumbers ?? true}
          onChange={(event) => runSetShowPageNumbers(event.target.checked)}
          disabled={!writable || busy}
          data-smoke="page-numbers"
        />
        显示页码
      </label>

      {patterns.length > 0 && (
        <div className={styles.patterns}>
          <span className={styles.patternsLabel}>版式</span>
          <div className={styles.patternGrid}>
            {patterns.map((pattern) => (
              <PatternScheme key={pattern.id} pattern={pattern} pageSize={draftPageSize} />
            ))}
          </div>
        </div>
      )}

      <div className={styles.row}>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={!writable || busy || !pending || sizes.length === 0}
          data-smoke="page-apply"
        >
          应用页面设置
        </button>
        {pending && <span className={styles.muted}>尚未应用</span>}
      </div>

      {error !== null && (
        <p className={styles.error} role="alert" data-smoke="page-settings-error">
          {error}
        </p>
      )}
      {notice !== null && (
        <p className={styles.notice} data-smoke="page-settings-notice">
          {notice}
        </p>
      )}

      <ConfirmDialog
        open={confirming}
        title="应用页面设置"
        description={
          <p>
            {`将按当前顺序重排未锁定的页面${lockedPages > 0 ? `；${lockedPages} 个锁定页会尽量保持原样` : ''}。`}
            可以用 Ctrl+Z 撤销这次改动。
          </p>
        }
        confirmLabel="应用"
        onConfirm={() => void apply()}
        onCancel={() => setConfirming(false)}
      />
    </section>
  )
}
