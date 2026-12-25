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
  useCharacterPortrait: () => ({portrait:{imageUrl:null},isLoading:false}),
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
  const panel = <TooltipProvider><CharacterDirectoryPanel bookId={42} totalChapters={6}
    currentChapterIndex={0} onNavigateToFirstMention={vi.fn()} /></TooltipProvider>
  const {unmount} = render(panel)
  expect(await screen.findByText('Emilia arrived.')).toBeInTheDocument()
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
