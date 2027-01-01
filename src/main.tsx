import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { Keyboard } from '@capacitor/keyboard'
import './index.css'
import App from './App.tsx'
import { installBridgeGuard } from './lib/bridgeGuard'
import { installFrameHandoff } from './lib/frameHandoff'
import { loadAuth } from './lib/auth'
import { startPerf } from './lib/perf'
import { applyTheme, getTheme } from './lib/theme'

installBridgeGuard()
startPerf()
applyTheme(getTheme())

// Signed in: start fetching and compiling the crypto WASM (5 MB) now, so it
// runs alongside React's first render and the sync store opening instead of
// after them. initRustCrypto later awaits the same module promise.
if (loadAuth() && location.pathname !== '/design') {
  import('@matrix-org/matrix-sdk-crypto-wasm').then((m) => m.initAsync()).catch(() => {})
}

if (Capacitor.isNativePlatform()) {
  Keyboard.setAccessoryBarVisible({ isVisible: false }).catch(() => {})
}
installFrameHandoff()

// Register up front rather than only when web push is enabled: the worker also
// caches the app shell, which is what lets a remote-loading native build (and
// the PWA) still open without connectivity. Fails harmlessly on origins where
// service workers aren't available, e.g. a bundled capacitor:// build.
// Not on a dev server: the worker keeps files for good, which is right for
// hashed build assets but shows old source in a preview after every edit.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}

const root = createRoot(document.getElementById('root')!)
// The design library: public, no login, linked from nowhere.
if (location.pathname === '/design') {
  import('./design/DesignLibrary').then(({ default: DesignLibrary }) => root.render(<DesignLibrary />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('location-picker')) {
  import('./dev/LocationPickerHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('watchlist')) {
  import('./dev/WatchlistHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('browser')) {
  import('./dev/BrowserHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('palette')) {
  import('./dev/PaletteHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('sidebar')) {
  import('./dev/SidebarHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('panes')) {
  import('./dev/PanesHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('jane')) {
  import('./dev/JaneHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('voice')) {
  import('./dev/VoiceHarness').then(({ default: Harness }) => root.render(<Harness />))
} else if (import.meta.env.DEV && new URLSearchParams(location.search).has('scrollkeep')) {
  import('./dev/ScrollKeepHarness').then(({ default: Harness }) => root.render(<Harness />))
} else {
  root.render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  )
}
