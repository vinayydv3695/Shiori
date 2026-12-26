// Install mock IPC before store initialization, only in browser mode.
import { isBrowserMode } from './lib/browserMock/initBrowserMock'
import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './styles/android-perf.css'
import App from './App.tsx'
import { ThemeProvider } from './providers/ThemeProvider'
import { ErrorBoundary } from './components/ErrorBoundary'
import { TooltipProvider } from './components/ui/tooltip'
import { MotionConfig } from 'framer-motion'
import { isAndroid, setNativeZoom } from './lib/tauri'
const BrowserSimulatorRoot = lazy(() => import('./components/simulator/BrowserSimulatorRoot')
  .then(m => ({ default: m.BrowserSimulatorRoot })))

// Restore desktop native webview zoom on early startup
if (typeof window !== 'undefined') {
  try {
    const cachedScale = localStorage.getItem('shiori-ui-scale');
    if (cachedScale) {
      const s = parseFloat(cachedScale);
      if (!isNaN(s) && s >= 0.5 && s <= 2.5) {
        void setNativeZoom(s);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

// Disable native browser context menu (Back, Forward, Reload, Inspect Element) on desktop
// in production builds when clicking on free space. Keeps it enabled in dev mode
// (or via localStorage 'shiori_dev_mode') for inspection and testing.
const isDevMode = import.meta.env.DEV || (typeof window !== 'undefined' && window.localStorage?.getItem('shiori_dev_mode') === 'true');

if (!isDevMode) {
  document.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    const isEditable = target && (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable ||
      target.closest('input, textarea, [contenteditable="true"]') !== null
    );
    if (!isEditable) {
      e.preventDefault();
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <TooltipProvider delayDuration={0}>
          <MotionConfig reducedMotion={isAndroid ? 'always' : 'never'}>
            {isBrowserMode() ? (
              <Suspense fallback={null}>
                <BrowserSimulatorRoot><App /></BrowserSimulatorRoot>
              </Suspense>
            ) : <App />}
          </MotionConfig>
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>,
)
