import { describe, expect, it } from 'vitest'
import { shootingInfoText } from './shootingInfo'

/** 插入拍摄信息（FR-DESC-02）：只拼现有字段，缺失项不写"未记录" */
describe('shootingInfoText', () => {
  it('时间与相机都有时用中点连接', () => {
    expect(shootingInfoText({ takenAt: '2026-10-01T12:00:00.000Z', camera: 'iPhone 15 Pro' })).toBe(
      '2026年10月1日 · iPhone 15 Pro'
    )
  })

  it('只有时间或只有相机时只给那一段', () => {
    expect(shootingInfoText({ takenAt: '2026-10-01T12:00:00.000Z', camera: null })).toBe('2026年10月1日')
    expect(shootingInfoText({ takenAt: null, camera: '  FUJIFILM X-T5  ' })).toBe('FUJIFILM X-T5')
  })

  it('两项都缺失时返回 null，界面据此禁用按钮', () => {
    expect(shootingInfoText({ takenAt: null, camera: null })).toBeNull()
    expect(shootingInfoText({ takenAt: null, camera: '   ' })).toBeNull()
  })
})
