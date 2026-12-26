import { expect, it, vi } from 'vitest'
import { paperFrame, turnPaper, usesPaper } from '@/components/reader/paperTurn'

const settings = {animationStyle:'curl', pageFlipEnabled:true, continuousFlow:false, pageFlipSpeed:500} as const

it('lifts in the middle of the turn and settles at both ends', () => {
  const frames = [0, .25, .5, .75, 1].map(t => paperFrame(t, 360, 740))
  expect(frames[0].x).toBe(360)
  expect(frames[4].x).toBe(0)
  expect(frames[0].radius).toBe(0)
  expect(frames[4].radius).toBeCloseTo(0)
  expect(frames[2].radius).toBeGreaterThan(frames[1].radius)
  expect(frames[1].radius).toBeCloseTo(frames[3].radius)
})

it('leaves continuous, disabled, reduced-motion and alternate transitions alone', () => {
  expect(usesPaper({...settings, continuousFlow:true})).toBe(false)
  expect(usesPaper({...settings, pageFlipEnabled:false})).toBe(false)
  expect(usesPaper({...settings, animationStyle:'slide'})).toBe(false)
  const host = document.createElement('div')
  const canvas = document.createElement('div')
  host.append(canvas)
  Object.defineProperties(canvas,{clientWidth:{value:400},clientHeight:{value:640}})
  vi.stubGlobal('matchMedia', () => ({matches:true}))
  try {
    expect(turnPaper(canvas,true,settings)).toBeUndefined()
    expect(host.children).toHaveLength(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

it.each([true, false])('draws and clears the sheet with CSS path support = %s', curves => {
  const host = document.createElement('div')
  document.body.append(host)
  const canvas = document.createElement('div')
  host.append(canvas)
  Object.defineProperties(canvas,{clientWidth:{value:600},clientHeight:{value:480}})
  vi.stubGlobal('matchMedia', () => ({matches:false}))
  vi.stubGlobal('CSS', {supports:()=>curves})
  let draw: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (fn:FrameRequestCallback) => { draw = fn; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  try {
    const finish = vi.fn()
    turnPaper(canvas,false,{...settings,pageFlipSpeed:750}, finish)
    draw!(10)
    draw!(385)
    expect(host.querySelector<HTMLElement>('.paper-fold')?.style.clipPath)
      .toContain(curves ? 'path(' : 'polygon(')
    expect(host.querySelector<HTMLElement>('.paper-turn')?.style.transform).toBe('scaleX(-1)')
    expect(finish).not.toHaveBeenCalled()
    draw!(760)
    expect(finish).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.paper-turn')).toBeNull()
  } finally {
    host.remove()
    vi.unstubAllGlobals()
  }
})
