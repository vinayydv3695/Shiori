import type { useReadingSettings } from '@/store/premiumReaderStore'

type Settings = Pick<ReturnType<typeof useReadingSettings.getState>,
  'animationStyle' | 'pageFlipEnabled' | 'pageFlipSpeed' | 'continuousFlow'>

export function usesPaper(settings: Settings) {
  return settings.pageFlipEnabled && settings.animationStyle === 'curl' && !settings.continuousFlow
}

// The bottom corner leads the top. The bowed crease and the free edge
// separate as the sheet lifts, then meet again as it clears the spine.
export function paperFrame(t: number, width: number, height: number) {
  const progress = t * t * (3 - 2 * t)
  const lift = Math.sin(Math.PI * t) ** 2
  const radius = Math.min(width * .22, height * .27) * lift
  const x = width * (1 - progress)
  const top = Math.min(width, x + radius * .62)
  const bottom = x - radius * .62
  const middle = x + radius * .52
  const curve = `Q ${middle} ${height / 2} ${bottom} ${height}`
  const sheet = `M0 0 H${top} ${curve} H0 Z`
  const back = `M${top} 0 ${curve} L${bottom - radius * 1.55} ${height - radius * .28}
    Q ${x - radius * .98} ${height / 2} ${top - radius * .6} ${radius * .08} Z`
  return {sheet, back, radius, x}
}

export function turnPaper(canvas: HTMLElement, forward: boolean, settings: Settings, onFinish?: () => void) {
  const host = canvas.parentElement
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (!host || !width || !height || !usesPaper(settings) ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  // Some WebView builds accept polygons but reject CSS path() values.
  const curves = window.CSS?.supports?.('clip-path', 'path("M0 0 H1 V1 Z")')


  // Keep the real reader live underneath. The temporary chapter copy is inert
  // and excluded from chapter and ID lookups.
  const layer = document.createElement('div')
  layer.className = 'paper-turn'
  layer.inert = true
  layer.setAttribute('aria-hidden', 'true')
  Object.assign(layer.style, {
    width: width+'px', height: height+'px', left: canvas.offsetLeft+'px', top: canvas.offsetTop+'px',
    transform: forward ? '' : 'scaleX(-1)',
  })
  const sheet = document.createElement('div')
  const copy = canvas.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[id],[data-chapter-index]').forEach(node => {
    node.removeAttribute('id')
    node.removeAttribute('data-chapter-index')
  })
  copy.removeAttribute('id')
  copy.style.transform = forward ? '' : 'scaleX(-1)'
  copy.classList.add('paper-copy')
  sheet.append(copy)
  const fold = document.createElement('div')
  fold.className = 'paper-fold'
  const flap = document.createElement('div')
  flap.className = 'paper-flap'
  flap.append(fold)
  const shadow = document.createElement('div')
  shadow.className = 'paper-shadow'
  layer.append(shadow, sheet, flap)
  host.append(layer)
  copy.scrollLeft = canvas.scrollLeft
  copy.scrollTop = canvas.scrollTop
  const duration = settings.pageFlipSpeed
  let start = 0
  let frame = 0
  const dispose = () => {
    cancelAnimationFrame(frame)
    layer.remove()
    onFinish?.()
  }
  const draw = (time: number) => {
    start ||= time
    const t = Math.min(1, (time - start) / duration)
    if (t >= 1 || !canvas.isConnected || !layer.isConnected) return dispose()
    const {sheet: outline, back, radius, x} = paperFrame(t, width, height)
    if (curves) {
      sheet.style.clipPath = `path("${outline}")`
      fold.style.clipPath = `path("${back.replace(/\s+/g, ' ')}")`
    } else {
      const top = Math.min(width, x + radius * .62)
      const bottom = x - radius * .62
      const edge = `${top}px 0, ${x + radius * .26}px 50%, ${bottom}px 100%`
      sheet.style.clipPath = `polygon(0 0, ${edge}, 0 100%)`
      fold.style.clipPath = `polygon(${edge}, ${bottom - 1.55 * radius}px ${height - radius * .28}px, ${x - radius}px 50%, ${top - .6 * radius}px ${radius * .08}px)`
    }
    const spread = Math.max(1, radius)
    fold.style.setProperty('--paper-angle', (90 + Math.atan2(radius * 1.6, height) * 180 / Math.PI) + 'deg')
    fold.style.backgroundSize = 2.6 * spread + 'px 100%'
    fold.style.backgroundPosition = (x - 1.9 * spread) + 'px 0'
    shadow.style.transform = `translateX(${x - spread}px) scaleX(${spread * 2})`
    shadow.style.opacity = String(Math.sin(Math.PI * t))
    frame = requestAnimationFrame(draw)
  }
  frame = requestAnimationFrame(draw)
  return dispose
}
