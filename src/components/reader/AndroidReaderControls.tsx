import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, List, Moon, Sun } from 'lucide-react'

interface Props {
  visible: boolean
  current: number
  total: number
  dark: boolean
  onPrevious: () => void
  onNext: () => void
  onContents: () => void
  onDisplay: () => void
  onTheme: () => void
  onSeek: (index: number) => void
  onScrubbing: (active: boolean) => void
}

export function AndroidReaderControls({
  visible, current, total, dark, onPrevious, onNext, onContents, onDisplay,
  onTheme, onSeek, onScrubbing,
}: Props) {
  const dragging = useRef(false)
  const [preview, setPreview] = useState<number | null>(null)
  const last = Math.max(0, total - 1)
  const index = Math.min(last, preview ?? current)
  function finish(value?: number) {
    if (!dragging.current) return
    dragging.current = false
    setPreview(null)
    onScrubbing(false)
    if (value !== undefined && value !== current) onSeek(value)
  }

  return (
    <nav aria-label="Reading controls" inert={!visible}
      className={`premium-android-bottom-bar ${visible ? '' : 'premium-android-bottom-bar--hidden'}`}
      onClick={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()}
      onTouchEnd={e => e.stopPropagation()}>
      {last > 0 && (
        <div className="android-chapter-seek">
          <span>Ch. {index + 1} <span>/ {total}</span></span>
          <input type="range" min={0} max={last} value={index}
            aria-label="Chapter scrubber" aria-valuetext={`Chapter ${index + 1} of ${total}`}
            style={{ '--scrub-progress': `${index / last * 100}%` } as React.CSSProperties}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              dragging.current = true
              onScrubbing(true)
            }}
            onChange={e => {
              const value = e.currentTarget.valueAsNumber
              if (dragging.current) setPreview(value)
              else onSeek(value)
            }}
            onPointerUp={e => finish(e.currentTarget.valueAsNumber)}
            onPointerCancel={() => finish()} onLostPointerCapture={() => finish()}
            className="premium-android-scrubber" />
        </div>
      )}
      <div className="android-reader-actions">
        <button type="button" onClick={onPrevious} disabled={current <= 0} aria-label="Previous chapter">
          <ChevronLeft/>Prev
        </button>
        <button type="button" onClick={onContents} aria-label="Table of Contents">
          <List/>Contents
        </button>
        <button type="button" onClick={onDisplay} aria-label="Typography settings">
          <span aria-hidden="true">Aa</span>Display
        </button>
        <button type="button" onClick={onTheme} aria-label="Toggle theme">
          {dark ? <Sun/> : <Moon/>}Theme
        </button>
        <button type="button" onClick={onNext} disabled={current >= last} aria-label="Next chapter">
          <ChevronRight/>Next
        </button>
      </div>
    </nav>
  )
}
