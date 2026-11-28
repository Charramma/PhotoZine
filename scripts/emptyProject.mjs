import { randomUUID } from 'node:crypto'

/**
 * 空项目文档：给冒烟脚本与开发用新建命令使用的夹具。
 *
 * 形状的唯一真值是 `src/shared/domain/project/schema.ts`，这里只是它的一个实例；
 * 写错或漂移不需要额外的守卫用例 —— `project:open` 会按契约校验并拒绝，冒烟随之失败。
 *
 * `templateId` 用随包发布的「编辑留白」：模板注册表在启动时就把它读进内存（D-08），
 * 空文档没有页，版式查询用不上，但模板身份从这里开始就是真的。
 */
export function emptyProject({ name, subtitle = '', now = new Date().toISOString(), id = randomUUID() }) {
  return {
    schemaVersion: 1,
    meta: { id, name, subtitle, coverPhotoId: null, createdAt: now, updatedAt: now },
    layout: { templateId: 'editorial-white', pageSize: 'A4-portrait', showPageNumbers: true },
    export: { quality: 'dpi300', includeCover: true },
    photos: [],
    pages: []
  }
}
