import { describe, expect, it } from 'vitest'
import { PHOTO_NAME_MAX_LENGTH } from '../constants'
import { makeDocument, makePhotoList, photoAt } from './__fixtures__/document'
import { renamePhoto } from './renamePhoto'
import type { ProjectDocument } from './schema'

/**
 * 照片重命名的纯逻辑（FR-PHOTO-04）：只动文档里的 `fileName`，扩展名跟着原文件走。
 * 磁盘改名由 `projectStore.saveProject` 落地，这里只断言"文档该长成什么样"。
 */

const document = (): ProjectDocument => makeDocument({ photos: makePhotoList(3) })
/** 夹具里的第一张照片：`makePhotoList` 生成的 id 与 `PHOTO_IDS` 不是同一组，从文档里取 */
const target = photoAt(makeDocument({ photos: makePhotoList(3) }).photos, 0).id

function applied(outcome: ReturnType<typeof renamePhoto>): ProjectDocument {
  if (outcome.kind !== 'applied') throw new Error(`预期改名生效，实际是 ${outcome.kind}`)
  return outcome.document
}

describe('照片重命名', () => {
  it('只改主名，扩展名跟着原来的文件走', () => {
    const next = applied(renamePhoto(document(), target, '海边日落'))
    expect(photoAt(next.photos, 0).fileName).toBe('海边日落.jpg')
    expect(photoAt(next.photos, 0).id).toBe(target)
  })

  it('把整名（含扩展名）粘进输入框也不会拼成「.jpg.jpg」', () => {
    const next = applied(renamePhoto(document(), target, '灯塔 02.JPG'))
    expect(photoAt(next.photos, 0).fileName).toBe('灯塔 02.jpg')
  })

  it('前后空白被收掉，只改空格等于没改', () => {
    const before = photoAt(document().photos, 0).fileName
    const stem = before.slice(0, before.lastIndexOf('.'))
    expect(renamePhoto(document(), target, `  ${stem}  `).kind).toBe('unchanged')
  })

  it('只改大小写也当改名（Windows 上仍要落一次 rename 才能改写大小写）', () => {
    const before = photoAt(document().photos, 0).fileName
    const lower = before.slice(0, before.lastIndexOf('.')).toLowerCase()
    const next = applied(renamePhoto(document(), target, lower))
    expect(photoAt(next.photos, 0).fileName).toBe(`${lower}.jpg`)
  })

  it('空名字、非法字符、以点号结尾都在命令层被拒，并说清为什么', () => {
    for (const input of ['   ', 'a/b', 'a:b', '日落.', 'x*y']) {
      const outcome = renamePhoto(document(), target, input)
      expect(outcome.kind).toBe('invalid')
      if (outcome.kind === 'invalid') expect(outcome.reason).not.toBe('')
    }
  })

  it('超过长度上限的名字被拒', () => {
    const outcome = renamePhoto(document(), target, '长'.repeat(PHOTO_NAME_MAX_LENGTH + 1))
    expect(outcome.kind).toBe('invalid')
  })

  it('与别的照片重名（大小写无关）被拒，并指出撞了哪一张', () => {
    const other = photoAt(document().photos, 1).fileName
    const outcome = renamePhoto(document(), target, other.toUpperCase().replace(/\.JPG$/, ''))
    expect(outcome.kind).toBe('invalid')
    if (outcome.kind === 'invalid') expect(outcome.reason).toContain(other)
  })

  it('照片不在项目里、或名字没变，都不产生改动', () => {
    expect(renamePhoto(document(), '99999999-9999-4999-8999-999999999999', '任意').kind).toBe('invalid')
    const before = photoAt(document().photos, 0).fileName
    expect(renamePhoto(document(), target, before.slice(0, -4)).kind).toBe('unchanged')
  })

  it('只换掉目标那张的名字，其余照片与页序原样保留', () => {
    const before = document()
    const next = applied(renamePhoto(before, target, '封面照'))
    expect(next.photos.map((photo) => photo.id)).toEqual(before.photos.map((photo) => photo.id))
    expect(next.pages).toEqual(before.pages)
    expect(photoAt(next.photos, 1).fileName).toBe(photoAt(before.photos, 1).fileName)
  })
})
