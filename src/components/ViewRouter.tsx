import { lazy, Suspense } from "react"
import { motion, AnimatePresence } from "framer-motion"
import { SectionErrorBoundary } from "./ErrorBoundary"
import { Book, isAndroid } from "@/lib/tauri"
import { DomainView } from "@/store/uiStore"
import { IS_STORE_BUILD } from "@/lib/storeConfig"

const LibraryGrid = lazy(() => import("./library/LibraryGrid").then(m => ({ default: m.LibraryGrid })))
const HomePage = lazy(() => import("./home/HomePage").then(m => ({ default: m.HomePage })))
const RSSFeedManager = lazy(() => import("./rss/RSSFeedManager"))
const RSSArticleList = lazy(() => import("./rss/RSSArticleList").then(m => ({ default: m.RSSArticleList })))
const HistoryView = lazy(() => import("./history/HistoryView").then(m => ({ default: m.HistoryView })))
const AnnotationsView = lazy(() => import("./annotations/AnnotationsView").then(m => ({ default: m.AnnotationsView })))
const StatisticsView = lazy(() => import("./statistics/StatisticsView").then(m => ({ default: m.StatisticsView })))
const OnlineBooksView = lazy(() => import("./online/OnlineBooksView").then(m => ({ default: m.OnlineBooksView })))
const OnlineMangaView = lazy(() => import("./online/OnlineMangaView").then(m => ({ default: m.OnlineMangaView })))
const OnlineMangaReader = lazy(() => import("./online/OnlineMangaReader").then(m => ({ default: m.OnlineMangaReader })))
const TorboxControlCenter = lazy(() => import("./TorboxControlCenter"))
const RecycleBinView = lazy(() => import("./RecycleBinView").then(m => ({ default: m.RecycleBinView })))
const AniListDashboard = lazy(() => import("./online/AniListDashboard").then(m => ({ default: m.AniListDashboard })))
const ShelfView = lazy(() => import("./shelves/ShelfView").then(m => ({ default: m.ShelfView })))
const MoreView = lazy(() => import("./more/MoreView").then(m => ({ default: m.MoreView })))

const LoadingSpinner = ({ className = "h-screen" }: { className?: string }) => (
  <div className={`flex items-center justify-center ${className}`}>
    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary" />
  </div>
)

import { SkeletonGrid } from "./online/SkeletonLoaders"
import { SectionSkeletonLoader } from "./ui/SectionSkeletonLoader"
import { CurrentView } from "@/store/uiStore"

export interface ViewRouterProps {
  currentView: CurrentView
  currentDomain: DomainView
  displayBooks: Book[]
  handleNavigate: (view: CurrentView) => void
  handleOpenBook: (id: number, location?: string, annotationId?: number) => void
  handleViewDetails: (id: number) => void
  handleEditBook: (id: number) => void
  handleDeleteBook: (id: number) => void
  searchQuery: string
  onSearchChange: (query: string) => void
  onOpenAdvancedFilter: () => void

  dialogs: any
}

export function ViewRouter({
  currentView,
  currentDomain,
  displayBooks,
  handleNavigate,
  handleOpenBook,
  handleViewDetails,
  handleEditBook,
  handleDeleteBook,
  searchQuery,
  onSearchChange,
  onOpenAdvancedFilter,

  dialogs
}: ViewRouterProps) {
  const pageVariants = {
    initial: { opacity: 0, y: 12, scale: 0.995 },
    in: { opacity: 1, y: 0, scale: 1 },
    out: { opacity: 0, y: -8, scale: 0.995 }
  };

  const pageTransition = {
    duration: 0.28,
    ease: [0.16, 1, 0.3, 1] // Apple-style cubic-bezier ease
  } as const;

  const viewContent = (
    <>
      {currentView === 'home' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}>
            <HomePage 
              onOpenBook={handleOpenBook} 
              onViewSeries={dialogs.openSeriesView}
              onViewRSS={() => handleNavigate('rss-articles')} 
              searchQuery={searchQuery}
              onSearchChange={onSearchChange}
              onOpenAdvancedFilter={onOpenAdvancedFilter}
              onOpenSettings={() => dialogs.setSettingsDialogOpen(true)}
            />
          </Suspense>
        )}

        {currentView === 'rss-feeds' && (
          <Suspense fallback={<SectionSkeletonLoader variant="list" />}>
            <RSSFeedManager onClose={() => handleNavigate('rss-articles')} />
          </Suspense>
        )}

        {currentView === 'rss-articles' && (
          <Suspense fallback={<SectionSkeletonLoader variant="list" />}>
            <RSSArticleList />
          </Suspense>
        )}

        {currentView === 'library' && (
          <SectionErrorBoundary label="Library">
            <Suspense fallback={<SectionSkeletonLoader variant="grid" />}>
              <LibraryGrid
                books={displayBooks}
                currentDomain={currentDomain}
                onBookClick={handleOpenBook}
                onViewDetails={handleViewDetails}
                onEditBook={handleEditBook}
                onDeleteBook={handleDeleteBook}
                onAddToShelf={dialogs.openShelfSelectDialog}
                onManageTags={dialogs.openTagSelectDialog}
                searchQuery={searchQuery}
                onSearchChange={onSearchChange}
                onOpenAdvancedFilter={onOpenAdvancedFilter}
                onViewSeries={dialogs.openSeriesView}
              />
            </Suspense>
          </SectionErrorBoundary>
        )}

        {currentView === 'annotations' && (
          <Suspense fallback={<SectionSkeletonLoader variant="list" />}>
            <AnnotationsView 
              onClose={() => handleNavigate('library')} 
              onOpenBook={handleOpenBook}
            />
          </Suspense>
        )}

        {currentView === 'history' && (
          <Suspense fallback={<SectionSkeletonLoader variant="history" />}>
            <HistoryView 
              onClose={() => handleNavigate('library')}
              onOpenBook={handleOpenBook}
              onViewDetails={handleViewDetails}
              onEditBook={handleEditBook}
              onDeleteBook={handleDeleteBook}
              onOpenStatistics={() => handleNavigate('statistics')}
              dialogs={dialogs}
            />
          </Suspense>
        )}

        {currentView === 'shelves' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}>
            <ShelfView onOpenBook={handleOpenBook} />
          </Suspense>
        )}

        {currentView === 'statistics' && (
          <Suspense fallback={<SectionSkeletonLoader variant="dashboard" />}>
            <StatisticsView onClose={() => handleNavigate('library')} />
          </Suspense>
        )}

        {currentView === 'online-books' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}><OnlineBooksView /></Suspense>
        )}

        {!IS_STORE_BUILD && currentView === 'online-manga' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}><OnlineMangaView /></Suspense>
        )}


        {!IS_STORE_BUILD && currentView === 'torbox-discover' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}><TorboxControlCenter initialTab="discover" /></Suspense>
        )}

        {!IS_STORE_BUILD && currentView === 'torbox-books' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}><TorboxControlCenter initialTab="books" /></Suspense>
        )}

        {!IS_STORE_BUILD && currentView === 'torbox-manga' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}><TorboxControlCenter initialTab="manga" /></Suspense>
        )}

        {currentView === 'recycle-bin' && (
          <Suspense fallback={<SectionSkeletonLoader variant="list" />}><RecycleBinView /></Suspense>
        )}

        {currentView === 'anilist' && (
          <Suspense fallback={<SectionSkeletonLoader variant="dashboard" />}>
            <AniListDashboard onOpenSettings={() => dialogs.setSettingsDialogOpen(true)} />
          </Suspense>
        )}

        {currentView === 'more' && (
          <Suspense fallback={<SectionSkeletonLoader variant="grid" />}>
            <MoreView
              onNavigateToView={handleNavigate}
              onOpenSettings={() => dialogs.setSettingsDialogOpen(true)}
            />
          </Suspense>
        )}
    </>
  );

  return (
    <div key={currentView} className="w-full h-full flex flex-col flex-1">
      {viewContent}
    </div>
  );
}
