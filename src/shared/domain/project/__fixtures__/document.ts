import type { PatternLookup } from '../invariants'
import { PROJECT_SCHEMA_VERSION, type PhotoItem, type ProjectDocument } from '../schema'
import type { Template } from '../../template/schema'

/** 测试夹具：一份形状完整、可直接落盘的项目文档，按需覆写（schema 一致性由 schema.test.ts 断言） */

export const PHOTO_IDS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333'
] as const

export const PAGE_IDS = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
] as const

const TEMPLATE_ID = 'editorial-white'

export function makePhoto(index = 0, patch: Partial<PhotoItem> = {}): PhotoItem {
  const id: string = PHOTO_IDS[index % PHOTO_IDS.length] as string
  return {
    id,
    fileName: `IMG_${id.slice(0, 8)}.jpg`,
    sourcePath: `/example-source/IMG_${id.slice(0, 8)}.jpg`,
    bytes: 4_200_000,
    hash: `${'a'.repeat(60)}${(index + 1).toString().padStart(4, '0')}`,
    takenAt: '2026-05-01T09:30:00.000Z',
    camera: 'iPhone 15 Pro',
    displayWidth: 4000,
    displayHeight: 3000,
    encodedWidth: 4000,
    encodedHeight: 3000,
    orientation: 1,
    aspect: 4 / 3,
    description: { blocks: [{ runs: [{ text: '海边的清晨' }] }] },
    ...patch
  }
}

/** 顺序类用例需要 n 张 id 与文件名都互不相同的照片（`makePhoto` 只覆盖 3 个固定 id） */
export function makePhotoList(count: number, patches: readonly (Partial<PhotoItem> | undefined)[] = []): PhotoItem[] {
  return Array.from({ length: count }, (_, index) => {
    const hex = index.toString(16).padStart(8, '0')
    const id = `${hex}-1111-4111-8111-${hex.padEnd(12, '0')}`
    return makePhoto(index, { id, fileName: `IMG_${id.slice(0, 8)}.jpg`, ...patches[index] })
  })
}

/**
 * 夹具里的单个取用（`noUncheckedIndexedAccess` 会让下标访问带 `undefined`）：
 * 越界直接报错，而不是让用例拿到 undefined 后在别处炸开。
 */
export function photoAt(photos: readonly PhotoItem[], index: number): PhotoItem {
  const photo = photos[index]
  if (photo === undefined) throw new Error(`夹具里没有下标 ${index} 的照片，共 ${photos.length} 张`)
  return photo
}

export function makeDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    meta: {
      id: '00000000-0000-4000-8000-000000000001',
      name: '夏日纪行',
      subtitle: '',
      coverPhotoId: PHOTO_IDS[0] as string,
      createdAt: '2026-05-02T02:00:00.000Z',
      updatedAt: '2026-05-02T02:00:00.000Z'
    },
    layout: { templateId: TEMPLATE_ID, pageSize: 'A4-portrait', showPageNumbers: true },
    export: { quality: 'dpi300', includeCover: true },
    photos: [makePhoto(0), makePhoto(1)],
    pages: [],
    ...overrides
  }
}

/** 落盘文本，供需要"磁盘原文"的用例使用 */
export function makeDocumentJson(document: ProjectDocument): string {
  return JSON.stringify(document, null, 2)
}

/** 用例里生成合法页 id（`pageSchema.id` 是 UUID）：已有页 id 固定，新页从这里取 */
let pageSequence = 0

export function nextPageId(): string {
  pageSequence += 1
  return `00000000-0000-4000-8000-${String(pageSequence).padStart(12, '0')}`
}

/** 按模板给不变式校验器一份版式查询：判读失败的用例要断言"自愈后零 fixes" */
export function lookupFor(template: Template): PatternLookup {
  return (patternId) => {
    const pattern = template.patterns.find((candidate) => candidate.id === patternId)
    return pattern === undefined
      ? undefined
      : { slotCount: pattern.slotCount, textCount: pattern.texts.length, allowRepeat: pattern.allowRepeat }
  }
}
