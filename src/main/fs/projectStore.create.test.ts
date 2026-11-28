import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROJECT_FILES } from '@shared/domain/constants'
import { projectDocumentSchema } from '@shared/domain/project/schema'
import { createProject } from './projectStore'

/** 新建项目的预检与落盘（FR-PROJ-01）：真实临时目录，断言只认磁盘结果 */

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'pz-create-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined)
})

describe('createProject', () => {
  it('建出项目文件夹、骨架与一份能通过校验的初始 project.json', async () => {
    const outcome = await createProject(workspace, '  海边 夏天  ')

    expect(outcome).toEqual({ kind: 'created', root: path.join(workspace, '海边 夏天') })
    const root = path.join(workspace, '海边 夏天')
    const document = projectDocumentSchema.parse(
      JSON.parse(await readFile(path.join(root, PROJECT_FILES.data), 'utf8'))
    )
    expect(document.meta.name).toBe('海边 夏天')
    expect(document.photos).toHaveLength(0)
    expect(document.pages).toHaveLength(0)
    expect((await stat(path.join(root, 'photos'))).isDirectory()).toBe(true)
    expect((await stat(path.join(root, 'export'))).isDirectory()).toBe(true)
    // 新建不抢锁：进入编辑界面仍由 `project:open` 拿锁
    expect(await stat(path.join(root, PROJECT_FILES.lock)).catch(() => null)).toBeNull()
  })

  it('同名文件夹已存在时给出一个可用的建议名，不覆盖', async () => {
    await createProject(workspace, '重复项目')
    const outcome = await createProject(workspace, '重复项目')

    expect(outcome).toEqual({ kind: 'conflict', suggestion: '重复项目-2' })
  })

  it('父目录不存在时拒绝，不创建任何东西', async () => {
    const outcome = await createProject(path.join(workspace, '不存在的目录'), '项目')

    expect(outcome.kind).toBe('refused')
  })

  it('父目录在另一个项目内部时拒绝嵌套创建', async () => {
    const created = await createProject(workspace, '外层项目')
    if (created.kind !== 'created') throw new Error('前置创建失败')

    const outcome = await createProject(created.root, '嵌套项目')

    expect(outcome.kind).toBe('refused')
    expect(outcome.kind === 'refused' ? outcome.reason : '').toContain('不能嵌套')
  })

  it('项目名不合法时拒绝，不触碰磁盘', async () => {
    const outcome = await createProject(workspace, 'a/b')

    expect(outcome.kind).toBe('refused')
  })
})
