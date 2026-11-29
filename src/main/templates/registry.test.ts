import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { APP_ASSET_DIRS, APP_RESOURCES_DIR } from '@shared/domain/constants'
import { readTemplates } from './registry'

/**
 * 直接拿仓库里真实发布的模板文件当夹具（总体设计稿 §9 测试条目）：
 * 模板与契约一起进版本库，任何一侧改动都会在这里被抓到，
 * 不允许出现"代码能跑、随包模板其实配错"的分叉。
 */
const SHIPPED_DIR = fileURLToPath(new URL(`../../../${APP_RESOURCES_DIR}/${APP_ASSET_DIRS.templates}`, import.meta.url))

const shippedJson = async (): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(SHIPPED_DIR, 'editorial-white.json'), 'utf8')) as Record<string, unknown>

/** 判定结果的路径带文件名前缀（`文件 › 字段`），断言时只取文件名那一段 */
const fileOf = (failure: { path: string }): string => failure.path.split(' › ')[0] ?? failure.path

async function tempTemplates(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pz-templates-'))
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
  }
  return dir
}

describe('随包发布的模板', () => {
  it('能解析、能过静态校验，文件名与模板 id 一致', async () => {
    const registry = await readTemplates(SHIPPED_DIR)
    expect(registry.failures).toEqual([])
    expect([...registry.templates.keys()]).toEqual(['editorial-white', 'travel-documentary'])
  })

  it('版式清单是对外契约的一部分，改名要过界面与文档', async () => {
    const template = (await readTemplates(SHIPPED_DIR)).templates.get('editorial-white')
    if (template === undefined) throw new Error('随包模板缺失 editorial-white')
    expect(template.name).toBe('编辑留白')
    expect(template.patterns.map((pattern) => `${pattern.role}:${pattern.id}`)).toEqual([
      'cover:cover-full',
      'content:hero-side',
      'content:pair-stack',
      'content:trio',
      'content:tall-pair',
      'content:essay',
      'cover:cover-full-landscape',
      'content:hero-side-landscape',
      'content:pair-stack-landscape',
      'content:trio-landscape',
      'content:tall-pair-landscape',
      'content:essay-landscape'
    ])
  })

  it('旅行纪实的版式清单同样受契约保护（FR-LAYOUT-01）', async () => {
    const template = (await readTemplates(SHIPPED_DIR)).templates.get('travel-documentary')
    if (template === undefined) throw new Error('随包模板缺失 travel-documentary')
    expect(template.name).toBe('旅行纪实')
    expect(template.patterns.map((pattern) => `${pattern.role}:${pattern.id}`)).toEqual([
      'cover:cover-bleed',
      'content:journey-full',
      'content:story-page',
      'content:duo-caption',
      'content:trio-strip',
      'content:diary-pair',
      'cover:cover-bleed-landscape',
      'content:journey-full-landscape',
      'content:story-page-landscape',
      'content:duo-caption-landscape',
      'content:trio-strip-landscape',
      'content:diary-pair-landscape'
    ])
  })

  it('每份随包模板都同时支持 A4 纵版与横版，且两种尺寸都有页码位置（FR-LAYOUT-04）', async () => {
    const { templates } = await readTemplates(SHIPPED_DIR)
    for (const template of templates.values()) {
      for (const pageSize of ['A4-portrait', 'A4-landscape'] as const) {
        expect(
          template.patterns.some((pattern) => pattern.pageSize === pageSize && pattern.role !== 'cover'),
          `${template.id} 缺少 ${pageSize} 的正文版式`
        ).toBe(true)
        expect(
          template.folio.some((folio) => folio.pageSize === pageSize),
          `${template.id} 缺少 ${pageSize} 的页码位置`
        ).toBe(true)
      }
    }
  })
})

describe('readTemplates 的失败隔离', () => {
  it('目录不可读时如实报告，不抛异常打断启动', async () => {
    const registry = await readTemplates(path.join(SHIPPED_DIR, 'no-such-dir'))
    expect([...registry.templates.keys()]).toEqual([])
    expect(registry.failures).toHaveLength(1)
    expect(registry.failures[0]?.message).toContain('模板目录不可读')
  })

  it('单个模板判读失败不连带拖垮同目录里其它模板', async () => {
    const good = await shippedJson()
    const firstPattern = (good['patterns'] as Record<string, unknown>[])[0]
    if (firstPattern === undefined) throw new Error('夹具模板缺少版式')
    const dir = await tempTemplates({
      'editorial-white.json': good,
      'broken-id.json': { ...good, id: 'not-the-file-name' },
      'broken-json.json': '{',
      'broken-shape.json': { ...good, patterns: [{ ...firstPattern, slotCount: 9 }] }
    })

    const registry = await readTemplates(dir)
    expect([...registry.templates.keys()]).toEqual(['editorial-white'])
    expect(registry.failures.map(fileOf)).toEqual(['broken-id.json', 'broken-json.json', 'broken-shape.json'])
  })
})
