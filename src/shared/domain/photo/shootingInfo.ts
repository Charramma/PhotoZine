import type { PhotoItem } from '../project/schema'

/**
 * 插入拍摄信息（需求文档 FR-DESC-02）：把照片的时间与相机拼成一段可插入的短句。
 * 日期按用户本机时区呈现，与导入时"墙上时间"的换算口径一致（总体设计稿 D-19）；
 * 两项都缺失时返回 null，界面据此禁用按钮而不是插入一句"未记录"。
 */

const DATE_FORMAT = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })

export function shootingInfoText(photo: Pick<PhotoItem, 'takenAt' | 'camera'>): string | null {
  const parts: string[] = []
  if (photo.takenAt !== null) {
    const date = new Date(photo.takenAt)
    if (!Number.isNaN(date.getTime())) parts.push(DATE_FORMAT.format(date))
  }
  const camera = photo.camera?.trim() ?? ''
  if (camera !== '') parts.push(camera)
  return parts.length === 0 ? null : parts.join(' · ')
}
