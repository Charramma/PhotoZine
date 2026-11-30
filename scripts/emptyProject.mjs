import { randomUUID } from 'node:crypto'

/**
 * 空项目文档：给冒烟脚本与开发用新建命令使用的夹具。
 *
 * 形状的唯一真值是 `src/shared/domain/project/schema.ts`，这里只是它的一个实例；
 * 写错或漂移不需要额外的守卫用例 —— `project:open` 会按契约校验并拒绝，冒烟随之失败。
 *
 * v2 起没有模板与封面：页面是一组自由摆放的元素，页面设置只有 A4 朝向、四边距与页码开关。
 * 空文档没有页，等用户点「新增页面」。
 */
export function emptyProject({ name, subtitle = '', now = new Date().toISOString(), id = randomUUID() }) {
  return {
    schemaVersion: 2,
    meta: { id, name, subtitle, createdAt: now, updatedAt: now },
    layout: {
      orientation: 'portrait',
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      showPageNumbers: true
    },
    export: { quality: 'dpi300' },
    photos: [],
    pages: []
  }
}
