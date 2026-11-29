import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { supportedPageSizes } from '@shared/domain/layout/pageSettings'
import type { Issue, PatternLookup, PatternSpec } from '@shared/domain/project/invariants'
import { templateSchema, type Pattern, type Template } from '@shared/domain/template/schema'
import { validateTemplate } from '@shared/domain/template/validate'
import type { TemplateSummary } from '@shared/ipc/contract'
import { TEMPLATES_DIR } from '../appResources'

/**
 * 模板注册表（总体设计稿 D-08）：读 `resources/templates/*.json` → 契约解析 → 静态校验 → 内存表。
 *
 * 模板是随包发布的只读资产，配错就等于产品出错，因此判读失败**只摘掉出问题的那个文件**并记下原因，
 * 不让整个应用起不来；引用它的文档页面按 I-08 提示重排，界面上的表现是"该模板不存在"。
 * 失败原因现在只有主进程 stderr，诊断日志入口随 T13 落地。
 */

export interface TemplateRegistry {
  templates: Map<string, Template>
  failures: Issue[]
}

function interpret(rawText: string, fileName: string): { template: Template } | { errors: Issue[] } {
  let json: unknown
  try {
    json = JSON.parse(rawText)
  } catch (error) {
    return { errors: [{ path: fileName, message: `内容不是合法 JSON：${(error as Error).message}` }] }
  }

  const parsed = templateSchema.safeParse(json)
  if (!parsed.success) {
    return {
      errors: parsed.error.issues.map((issue) => ({
        path: `${fileName} › ${issue.path.join('.')}`,
        message: issue.message
      }))
    }
  }

  const issues = validateTemplate(parsed.data)
  if (issues.length > 0) {
    return { errors: issues.map((issue) => ({ path: `${fileName} › ${issue.path}`, message: issue.message })) }
  }

  if (parsed.data.id !== path.basename(fileName, '.json')) {
    return {
      errors: [
        {
          path: `${fileName} › id`,
          message: `模板 id「${parsed.data.id}」与文件名不一致，同一份资产上的两个标识迟早分叉`
        }
      ]
    }
  }

  return { template: parsed.data }
}

/** 读一个目录里的全部模板。与全局状态无关，测试可以直接拿它校验仓库里真实发布的模板文件 */
export async function readTemplates(dir: string): Promise<TemplateRegistry> {
  const templates = new Map<string, Template>()
  const failures: Issue[] = []

  let files: string[]
  try {
    files = (await readdir(dir))
      .filter((name) => name.endsWith('.json'))
      .sort()
  } catch (error) {
    failures.push({ path: dir, message: `模板目录不可读：${(error as Error).message}` })
    return { templates, failures }
  }

  for (const fileName of files) {
    try {
      const outcome = interpret(await readFile(path.join(dir, fileName), 'utf8'), fileName)
      if ('template' in outcome) templates.set(outcome.template.id, outcome.template)
      else failures.push(...outcome.errors)
    } catch (error) {
      failures.push({ path: fileName, message: `读取失败：${(error as Error).message}` })
    }
  }

  return { templates, failures }
}

let current: TemplateRegistry | null = null

/** 启动时加载一次（app ready 后、建窗口前），此后所有取用都走同一份内存表 */
export async function initTemplateRegistry(): Promise<TemplateRegistry> {
  current = await readTemplates(TEMPLATES_DIR)
  for (const failure of current.failures) console.error(`[模板] ${failure.path}：${failure.message}`)
  return current
}

function requiredRegistry(): TemplateRegistry {
  if (current === null) throw new Error('模板注册表尚未初始化：ipc 处理必须在 initTemplateRegistry 之后')
  return current
}

export function getTemplate(id: string): Template | undefined {
  return requiredRegistry().templates.get(id)
}

/**
 * 模板清单（FR-LAYOUT-04）：可用尺寸由该模板的版式派生，不落第二份清单（§4.1）。
 * 只暴露身份与尺寸，全量配置仍按 id 单独取。
 */
export function listTemplates(): TemplateSummary[] {
  return [...requiredRegistry().templates.values()].map((template) => ({
    id: template.id,
    name: template.name,
    pageSizes: supportedPageSizes(template)
  }))
}

/** 版式声明投影给不变式校验器（I-04 与 I-08 只用到这三个数） */
function patternSpec(pattern: Pattern): PatternSpec {
  return { slotCount: pattern.slotCount, textCount: pattern.texts.length, allowRepeat: pattern.allowRepeat }
}

/**
 * 按文档所用的模板给出版式查询：同一个 `patternId` 在不同模板里是两个不同的版式，
 * 所以查询必须绑定模板身份。模板不存在时一律返回"未知版式"，校验器据此只告警、不猜槽位数。
 */
export function patternLookupForTemplate(templateId: string): PatternLookup {
  const patterns = requiredRegistry().templates.get(templateId)?.patterns
  if (patterns === undefined) return () => undefined
  return (patternId: string): PatternSpec | undefined => {
    const pattern = patterns.find((candidate) => candidate.id === patternId)
    return pattern === undefined ? undefined : patternSpec(pattern)
  }
}
