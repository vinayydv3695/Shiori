// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MetadataSearchDialog } from './MetadataSearchDialog';
import { api } from '../../lib/tauri';
import { invoke } from '@tauri-apps/api/core';

const mocks = vi.hoisted(() => ({ books: [{ id: 4, title: 'Existing', authors: [{ name: 'Old Author' }], file_format: 'epub', isbn: '123' }, { id: 5, title: 'Next', authors: [], file_format: 'epub' }],
  updateBookMetadata: vi.fn(), success: vi.fn(), error: vi.fn() }));

vi.mock('../../lib/tauri', () => ({ api: { searchBookMetadata: vi.fn() }, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async (command: string) => command === 'apply_selected_metadata') }));
vi.mock('@/store/libraryStore', () => ({ useLibraryStore: Object.assign((selector: (s: any) => any) => selector({ books: mocks.books }), { getState: () => ({ books: mocks.books }) }) }));
vi.mock('@/store/preferencesStore', () => ({ usePreferencesStore: (selector: (s: any) => any) => selector({ preferences: {} }) }));
vi.mock('@/store/toastStore', () => ({ useToast: () => ({ success: mocks.success, error: mocks.error }) }));
vi.mock('@/lib/externalLinks', () => ({ openExternal: vi.fn() }));
vi.mock('@/components/ui/tooltip', () => ({ AppTooltip: ({ children }: any) => <>{children}</> }));

const wikipedia = { open_library_id: 'wikipedia:book', title: 'A Wiki Book', description: 'Synopsis', cover_url_small: null, cover_url_medium: null, cover_url_large: null, authors: [], publishers: [], publish_date: null, subjects: [], isbn_10: [], isbn_13: [], number_of_pages: null, languages: [], source: 'wikipedia', source_url: 'https://en.wikipedia.org/wiki/Book' };
const anilist = { ...wikipedia, open_library_id: 'anilist:7', title: 'Ani Book', source: 'anilist', source_url: 'https://anilist.co/manga/7' };

describe('MetadataSearchDialog providers', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.books = [{ id: 4, title: 'Existing', authors: [{ name: 'Old Author' }], file_format: 'epub', isbn: '123' }, { id: 5, title: 'Next', authors: [], file_format: 'epub' }]; });

  it('sends selected providers, shows source, and opens the manual preview without Open Library detail lookup', async () => {
    vi.mocked(api.searchBookMetadata).mockResolvedValue([wikipedia] as any);
    render(<MetadataSearchDialog open onOpenChange={vi.fn()} bookIds={[4]} bookTitle="A Wiki Book" onMetadataSelected={vi.fn()} />);
    await screen.findByText('A Wiki Book');
    expect(api.searchBookMetadata).toHaveBeenCalledWith('A Wiki Book', 'Old Author', ['openlibrary', 'anilist', 'wikipedia']);
    expect(screen.getAllByText('Wikipedia').length).toBeGreaterThan(0);
    expect(screen.getByText('View source').getAttribute('href')).toBe('https://en.wikipedia.org/wiki/Book');
    fireEvent.click(screen.getByRole('button', { name: 'Use This' }));
    expect(await screen.findByText('Review Metadata & Cover')).toBeTruthy();
    expect(api.searchBookMetadata).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Apply Metadata Only' }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalled());
    const applyCall = vi.mocked(invoke).mock.calls.find(([command]) => command === 'apply_selected_metadata');
    const appliedMetadata = (applyCall?.[1] as any)?.metadata;
    expect(appliedMetadata).toMatchObject({ source: 'wikipedia', title: 'A Wiki Book', description: 'Synopsis' });
    expect(appliedMetadata).not.toHaveProperty('authors');
    expect(appliedMetadata).not.toHaveProperty('publisher');
    expect(appliedMetadata).not.toHaveProperty('isbn');
    expect(appliedMetadata).not.toHaveProperty('openLibraryId');
  });

  it('sends AniList-only selection and keeps its namespaced ID out of the Open Library field', async () => {
    vi.mocked(api.searchBookMetadata).mockResolvedValue([anilist] as any);
    render(<MetadataSearchDialog open onOpenChange={vi.fn()} bookIds={[4]} bookTitle="Ani Book" onMetadataSelected={vi.fn()} />);
    await screen.findByText('Ani Book');
    fireEvent.click(screen.getByText('OpenLibrary (Books)').closest('label')!.querySelector('input')!);
    fireEvent.click(screen.getByText('Wikipedia').closest('label')!.querySelector('input')!);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(api.searchBookMetadata).toHaveBeenCalledWith('Ani Book', 'Old Author', ['anilist']));
    expect((await screen.findByText('View source')).getAttribute('href')).toBe('https://anilist.co/manga/7');
    fireEvent.click(screen.getByRole('button', { name: 'Use This' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply Metadata Only' }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalled());
    const applyCall = vi.mocked(invoke).mock.calls.find(([command]) => command === 'apply_selected_metadata');
    const appliedMetadata = (applyCall?.[1] as any)?.metadata;
    expect(appliedMetadata).toMatchObject({ source: 'anilist', anilistId: '7' });
    expect(appliedMetadata).not.toHaveProperty('openLibraryId');
  });

  it('passes provider selection in batch lookups and discards results from a changed provider selection', async () => {
    let finish!: (r: any[]) => void;
    vi.mocked(api.searchBookMetadata).mockReturnValue(new Promise(resolve => { finish = resolve; }) as any);
    render(<MetadataSearchDialog open onOpenChange={vi.fn()} bookIds={[4, 5]} onMetadataSelected={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Start Batch Search/ }));
    await waitFor(() => expect(api.searchBookMetadata).toHaveBeenCalled());
    expect(api.searchBookMetadata).toHaveBeenCalledWith('Existing', 'Old Author', ['openlibrary', 'anilist', 'wikipedia']);
    fireEvent.click(screen.getByLabelText('Wikipedia'));
    finish([wikipedia]);
    await waitFor(() => expect(screen.queryByText('A Wiki Book')).toBeNull());
  });

  it('disables lookup when no providers are selected', () => {
    render(<MetadataSearchDialog open onOpenChange={vi.fn()} bookIds={[4]} bookTitle="Existing" onMetadataSelected={vi.fn()} />);
    for (const label of ['OpenLibrary (Books)', 'AniList (Manga)', 'Wikipedia']) {
      fireEvent.click(screen.getByText(label).closest('label')!.querySelector('input')!);
    }
    expect((screen.getByRole('button', { name: /Search|Searching/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.searchBookMetadata).toHaveBeenCalledTimes(1);
  });

  it('only offers AniList for manga searches', () => {
    render(<MetadataSearchDialog open onOpenChange={vi.fn()} bookIds={[4]} isManga bookTitle="Manga title" onMetadataSelected={vi.fn()} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.getByText('AniList (Manga)')).toBeTruthy();
    expect(screen.queryByText('OpenLibrary (Books)')).toBeNull();
    expect(screen.queryByText('Wikipedia')).toBeNull();
  });
});
