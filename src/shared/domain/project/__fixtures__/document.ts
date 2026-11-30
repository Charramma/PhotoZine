import { DEFAULT_PROJECT, PAGE_ELEMENTS } from '../../constants'
import { PROJECT_SCHEMA_VERSION, type PageItem, type PhotoItem, type ProjectDocument } from '../schema'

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

const defaultMargins = () => {
  const margin = DEFAULT_PROJECT.marginsMm
  return { top: margin, right: margin, bottom: margin, left: margin }
}

export function makeDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    meta: {
      id: '00000000-0000-4000-8000-000000000001',
      name: '夏日纪行',
      subtitle: '',
      createdAt: '2026-05-02T02:00:00.000Z',
      updatedAt: '2026-05-02T02:00:00.000Z'
    },
    layout: { orientation: DEFAULT_PROJECT.orientation, marginsMm: defaultMargins(), showPageNumbers: true },
    export: { quality: 'dpi300' },
    photos: [makePhoto(0), makePhoto(1)],
    pages: [],
    ...overrides
  }
}

export function makePage(index = 0, patch: Partial<PageItem> = {}): PageItem {
  const id: string = PAGE_IDS[index % PAGE_IDS.length] as string
  return { id, elements: [], ...patch }
}

/** 一页放一张照片与它的描述，供版面、导出与不变式用例复用 */
export function makePhotoPage(photo: PhotoItem = makePhoto(0)): PageItem {
  return {
    id: PAGE_IDS[0] as string,
    elements: [
      { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', kind: 'photo', photoId: photo.id, rect: { x: 10, y: 10, w: 80, h: 60 } },
      {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        kind: 'description',
        photoId: photo.id,
        rect: { x: 10, y: 74, w: 80 },
        fontFamily: 'PZ Serif',
        fontSizePt: PAGE_ELEMENTS.fontSizePt
      }
    ]
  }
}

/** 落盘文本，供需要“磁盘原文”的用例使用 */
export function makeDocumentJson(document: ProjectDocument): string {
  return JSON.stringify(document, null, 2)
}

/** 用例里生成合法页 id（`pageSchema.id` 是 UUID）：已有页 id 固定，新页从这里取 */
let pageSequence = 0

export function nextPageId(): string {
  pageSequence += 1
  return `00000000-0000-4000-8000-${String(pageSequence).padStart(12, '0')}`
}

/** 用例里生成合法元素 id */
let elementSequence = 0

export function nextElementId(): string {
  elementSequence += 1
  return `00000000-0000-4000-9000-${String(elementSequence).padStart(12, '0')}`
}
