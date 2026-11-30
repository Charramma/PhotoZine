import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { pickRulerStep, rulerTicks } from './rulerScale'
import styles from './CanvasRulers.module.css'

/**
 * 工作区标尺：贴在画布可视区的上边与左边，0 点对齐纸张左上角，单位毫米。
 * 刻度随缩放与滚动重算；鼠标在画布上移动时用细线标出当前位置。
 * 只做定位参考，不参与版面几何，也不进入打印与导出。
 */

const RULER_THICKNESS = 22

interface CanvasRulersProps {
  stageRef: RefObject<HTMLDivElement | null>
  pageRef: RefObject<HTMLDivElement | null>
  widthMm: number
}

interface RulerMetrics {
  stageLeft: number
  stageTop: number
  width: number
  height: number
  originX: number
  originY: number
  pxPerMm: number
}

export function CanvasRulers({ stageRef, pageRef, widthMm }: CanvasRulersProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [metrics, setMetrics] = useState<RulerMetrics | null>(null)

  useLayoutEffect(() => {
    const host = hostRef.current
    const stage = stageRef.current
    const page = pageRef.current
    if (host === null || stage === null || page === null) return
    let frame = 0

    const measure = (): void => {
      frame = 0
      const hostRect = host.getBoundingClientRect()
      const stageRect = stage.getBoundingClientRect()
      const pageRect = page.getBoundingClientRect()
      if (pageRect.width <= 0 || widthMm <= 0) {
        setMetrics(null)
        return
      }
      setMetrics({
        stageLeft: stageRect.left - hostRect.left,
        stageTop: stageRect.top - hostRect.top,
        width: stage.clientWidth,
        height: stage.clientHeight,
        originX: pageRect.left - stageRect.left,
        originY: pageRect.top - stageRect.top,
        pxPerMm: pageRect.width / widthMm
      })
    }

    const schedule = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(measure)
    }

    measure()
    stage.addEventListener('scroll', schedule, { passive: true })
    const observer = new ResizeObserver(schedule)
    observer.observe(host)
    observer.observe(stage)
    observer.observe(page)
    window.addEventListener('resize', schedule)
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame)
      stage.removeEventListener('scroll', schedule)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [pageRef, stageRef, widthMm])

  const scale = useMemo(() => {
    if (metrics === null) return null
    const step = pickRulerStep(metrics.pxPerMm)
    return {
      horizontal: rulerTicks(metrics.originX, metrics.width, metrics.pxPerMm, step),
      vertical: rulerTicks(metrics.originY, metrics.height, metrics.pxPerMm, step)
    }
  }, [metrics])

  return (
    <div ref={hostRef} className={styles.host} aria-hidden="true">
      {metrics !== null && scale !== null && (
        <>
          <div
            className={styles.top}
            style={{ left: metrics.stageLeft, top: metrics.stageTop, width: metrics.width }}
            data-smoke="ruler-top"
          >
            {scale.horizontal.map((tick) => (
              <span
                key={tick.mm}
                className={tick.major ? styles.tickMajorTop : styles.tickMinorTop}
                style={{ left: tick.posPx }}
              />
            ))}
            {scale.horizontal
              .filter((tick) => tick.major)
              .map((tick) => (
                <span
                  key={`label-${tick.mm}`}
                  className={styles.labelTop}
                  style={{ left: tick.posPx }}
                  data-smoke="ruler-label"
                >
                  {tick.mm}
                </span>
              ))}
          </div>

          <div
            className={styles.left}
            style={{ left: metrics.stageLeft, top: metrics.stageTop, height: metrics.height }}
            data-smoke="ruler-left"
          >
            {scale.vertical.map((tick) => (
              <span
                key={tick.mm}
                className={tick.major ? styles.tickMajorLeft : styles.tickMinorLeft}
                style={{ top: tick.posPx }}
              />
            ))}
            {scale.vertical
              .filter((tick) => tick.major)
              .map((tick) => (
                <span
                  key={`label-${tick.mm}`}
                  className={styles.labelLeft}
                  style={{ top: tick.posPx }}
                  data-smoke="ruler-label"
                >
                  {tick.mm}
                </span>
              ))}
          </div>

          <div
            className={styles.corner}
            style={{ left: metrics.stageLeft, top: metrics.stageTop }}
            data-smoke="ruler-corner"
          >
            mm
          </div>

          <RulerCursor stageRef={stageRef} stageLeft={metrics.stageLeft} stageTop={metrics.stageTop} />
        </>
      )}
    </div>
  )
}

interface RulerCursorProps {
  stageRef: RefObject<HTMLDivElement | null>
  stageLeft: number
  stageTop: number
}

/** 鼠标位置指示线：只更新这两根细线，滚动与刻度重算不受影响。 */
function RulerCursor({ stageRef, stageLeft, stageTop }: RulerCursorProps) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return

    const move = (event: PointerEvent): void => {
      const rect = stage.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      setPoint(
        x < 0 || y < 0 || x > stage.clientWidth || y > stage.clientHeight
          ? null
          : { x, y }
      )
    }
    const leave = (): void => setPoint(null)

    stage.addEventListener('pointermove', move)
    stage.addEventListener('pointerleave', leave)
    stage.addEventListener('scroll', leave, { passive: true })
    return () => {
      stage.removeEventListener('pointermove', move)
      stage.removeEventListener('pointerleave', leave)
      stage.removeEventListener('scroll', leave)
    }
  }, [stageRef])

  if (point === null) return null
  return (
    <>
      <span
        className={styles.cursorVertical}
        style={{ left: stageLeft + point.x, top: stageTop, height: RULER_THICKNESS }}
        data-smoke="ruler-cursor"
      />
      <span
        className={styles.cursorHorizontal}
        style={{ left: stageLeft, top: stageTop + point.y, width: RULER_THICKNESS }}
      />
    </>
  )
}
