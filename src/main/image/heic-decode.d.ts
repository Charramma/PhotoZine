/**
 * heic-decode 没有随包类型，这里补齐我们真正用到的那一面（AGENTS.md §2.2 强类型）。
 * 只声明解码：它内部的 jimp 重编码我们不碰，编码统一交给 sharp（总体设计稿 §5、AGENTS.md §8.1）。
 */
declare module 'heic-decode' {
  export interface HeicDecoded {
    /** 已按容器 irot/imir 摆正的像素宽高 */
    width: number
    height: number
    /** RGBA 逐行像素 */
    data: Uint8ClampedArray
  }

  export interface HeicDecodeOptions {
    buffer: Uint8Array
  }

  /** 容器里的一张顶层图：先看尺寸，确定主图后再解像素 */
  export interface HeicImageHandle {
    width: number
    height: number
    decode(): Promise<HeicDecoded>
  }

  /** `all` 返回的数组带一个释放句柄：用完必须 `dispose()`，否则 wasm 侧会留着图 */
  export interface HeicAllImages extends Array<HeicImageHandle> {
    dispose(): void
  }

  interface DecodeHeic {
    (options: HeicDecodeOptions): Promise<HeicDecoded>
    all(options: HeicDecodeOptions): Promise<HeicAllImages>
  }

  const decodeHeic: DecodeHeic
  export default decodeHeic
}
