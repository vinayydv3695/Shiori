import { render, fireEvent, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AndroidReaderControls } from '@/components/reader/AndroidReaderControls'

function actions() {
  return {
    onPrevious: vi.fn(), onNext: vi.fn(), onContents: vi.fn(), onDisplay: vi.fn(),
    onTheme: vi.fn(), onSeek: vi.fn(), onScrubbing: vi.fn(),
  }
}

it('keeps chapter controls separate from reader gestures and handles single chapter books', () => {
  const props = actions()
  const readerTap = vi.fn()
  render(<div onClick={readerTap}>
    <AndroidReaderControls {...props} visible current={0} total={1} dark={false}/>
  </div>)
  expect(screen.queryByRole('slider')).toBeNull()
  expect(screen.getByLabelText('Previous chapter')).toBeDisabled()
  expect(screen.getByLabelText('Next chapter')).toBeDisabled()
  fireEvent.click(screen.getByLabelText('Typography settings'))
  fireEvent.click(screen.getByLabelText('Table of Contents'))
  fireEvent.click(screen.getByLabelText('Toggle theme'))
  expect(props.onDisplay).toHaveBeenCalledOnce()
  expect(props.onContents).toHaveBeenCalledOnce()
  expect(props.onTheme).toHaveBeenCalledOnce()
  expect(readerTap).not.toHaveBeenCalled()
})

it('previews a drag without navigating, commits once on release and discards cancellations', () => {
  const props = actions()
  render(<AndroidReaderControls {...props} visible current={7} total={17} dark/>)
  const slider = screen.getByRole('slider')
  slider.setPointerCapture = vi.fn()
  fireEvent.pointerDown(slider, {isPrimary:true, button:0, pointerId:1})
  fireEvent.change(slider, {target:{value:'12'}})
  expect(slider).toHaveAttribute('aria-valuetext', 'Chapter 13 of 17')
  expect(props.onSeek).not.toHaveBeenCalled()
  fireEvent.pointerUp(slider)
  fireEvent.lostPointerCapture(slider)
  expect(props.onSeek).toHaveBeenCalledExactlyOnceWith(12)
  expect(props.onScrubbing.mock.calls).toEqual([[true],[false]])
  fireEvent.pointerDown(slider, {isPrimary:true, button:0, pointerId:2})
  fireEvent.change(slider, {target:{value:'4'}})
  fireEvent.pointerCancel(slider)
  expect(props.onSeek).toHaveBeenCalledOnce()
  expect(slider).toHaveAttribute('aria-valuetext', 'Chapter 8 of 17')
  fireEvent.change(slider, {target:{value:'8'}})
  expect(props.onSeek).toHaveBeenLastCalledWith(8)
})
