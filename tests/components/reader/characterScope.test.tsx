import { useCharacterPortrait } from '@/lib/characterImageService'
import { setupIntersectionMocking, resetIntersectionMocking, mockIsIntersecting } from 'react-intersection-observer/test-utils'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { it, vi, expect } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { CharacterDirectoryPanel } from '@/components/reader/CharacterDirectoryPanel'
import { scanBookCharacterNetwork } from '@/lib/characterTracker'

vi.mock('@/lib/tauri', () => ({isAndroid:false, api:{getBook:async()=>({title:'Example'})}}))
vi.mock('@/lib/characterTracker', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/characterTracker')>(),
  scanBookCharacterNetwork:vi.fn(),
}))
vi.mock('@/lib/characterImageService', () => ({
  useCharacterPortrait: vi.fn(() => ({portrait:{imageUrl:null},isLoading:false})),
}))
vi.mock('@/lib/storyBoundary', () => {
  const boundary = {chapter:0,prefix:'Read'}
  return {
    useStoryBoundary: (_book:number,_chapter:number,enabled:boolean) => enabled ? boundary : null,
  }
})
vi.mock('@/store/aiStore', () => ({useAIStore:()=>false}))
vi.mock('@/lib/ai/aiClient', () => ({getCharacterRecap:vi.fn()}))

it('starts with all chapters and online portraits, then limits scans to the read prefix', async () => {
  localStorage.clear()
  const scan = vi.mocked(scanBookCharacterNetwork)
  scan.mockResolvedValueOnce({
    characters:[{name:'Emilia',avatarColor:'#456',totalMentions:3,chapters:[5],
      firstMention:{chapterIndex:5,charOffset:1,sentenceSnippet:'Emilia arrived.'}}],edges:[],
  }).mockResolvedValue({characters:[],edges:[]})
  const jump = vi.fn()
  const panel = <TooltipProvider><CharacterDirectoryPanel bookId={42} totalChapters={6}
    currentChapterIndex={0} onNavigateToFirstMention={jump} /></TooltipProvider>
  const {unmount} = render(panel)
  expect(await screen.findByText('Emilia arrived.')).toBeInTheDocument()
  const excerpt = screen.getByText('Excerpt')
  expect(excerpt.closest('details')?.open).toBe(false)
  fireEvent.click(excerpt)
  expect(excerpt.closest('details')?.open).toBe(true)
  expect(jump).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:/first mention in chapter 6/}))
  expect(jump).toHaveBeenCalledWith(5,'Emilia','Emilia arrived.')
  expect(scan.mock.calls[0][6]).toBeUndefined()
  expect(screen.getByRole('switch',{name:'Online portraits'})).toBeChecked()
  fireEvent.click(screen.getByRole('switch',{name:'Avoid spoilers'}))
  expect(screen.queryByText('Emilia arrived.')).toBeNull()
  await waitFor(()=>expect(scan.mock.calls[1]?.[6]).toEqual({chapter:0,prefix:'Read'}))
  fireEvent.click(screen.getByRole('switch',{name:'Online portraits'}))
  unmount()
  render(panel)
  expect(screen.getByRole('switch',{name:'Avoid spoilers'})).toBeChecked()
  expect(screen.getByRole('switch',{name:'Online portraits'})).not.toBeChecked()
})

it('keeps offscreen names visible to search while deferring online portrait requests', async () => {
  localStorage.clear()
  setupIntersectionMocking(vi.fn)
  try {
    vi.mocked(useCharacterPortrait).mockClear()
    vi.mocked(scanBookCharacterNetwork).mockResolvedValueOnce({
      characters:[{name:'Ram',avatarColor:'#456',totalMentions:2,chapters:[2],
        firstMention:{chapterIndex:2,charOffset:0,sentenceSnippet:'Ram arrived.'}}],edges:[],
    })
    render(<TooltipProvider><CharacterDirectoryPanel bookId={44} totalChapters={6}
      currentChapterIndex={0} onNavigateToFirstMention={vi.fn()} /></TooltipProvider>)
    const row = (await screen.findByText('Ram')).closest('.cast-entry')!
    const enabled = () => vi.mocked(useCharacterPortrait).mock.calls.some(([name,,,online]) => name === 'Ram' && online)
    expect(enabled()).toBe(false)
    mockIsIntersecting(row, true)
    await waitFor(() => expect(enabled()).toBe(true))
  } finally {
    resetIntersectionMocking()
  }
})
