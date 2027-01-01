import { lazy, Suspense, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AppErrorBoundary } from './components/ErrorBoundary.tsx';
import { getHfPerGbp, subscribeHfRate } from './lib/currency.ts';
import { bootstrapDevnet, loadDemoHfRate, restorePersistedStandaloneSession } from './unyt/session.ts';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/plus-jakarta-sans';
import './index.css';

// Development only: `?devnet=<agent>` runs the app as an agent of the local HomesDemo Test
// network (see unyt/devnet). `import.meta.env.DEV` is false in production builds, so neither
// the devnet bootstrap nor its panel can run there.
const DevEscrowPanel = import.meta.env.DEV
  ? lazy(() => import('./unyt/DevEscrowPanel.tsx').then(m => ({ default: m.DevEscrowPanel })))
  : null;

/** Re-renders the app when the HF rate changes (devnet pricing oracle). */
function AppWithHfRate() {
  useSyncExternalStore(subscribeHfRate, getHfPerGbp);
  return <App />;
}

async function start() {
  let devnet = false;
  if (import.meta.env.DEV) {
    devnet = await bootstrapDevnet().catch(err => {
      console.error(err);
      return false;
    });
    // DEMO pricing oracle rate for HF prices (HOT stand-in; TODO(release): actual HoloFuel
    // pricing). Waits briefly so the first render already uses it; otherwise it arrives later.
    if (devnet) await Promise.race([loadDemoHfRate(), new Promise(r => setTimeout(r, 4000))]);
  }
  if (!devnet) {
    const standaloneRestored = await restorePersistedStandaloneSession().catch(err => {
      console.warn('Standalone wallet restore skipped:', err);
      return false;
    });
    if (standaloneRestored) {
      await Promise.race([loadDemoHfRate(), new Promise(r => setTimeout(r, 3000))]);
    }
  }
  createRoot(document.getElementById('root')!).render(
    <AppErrorBoundary>
      <AppWithHfRate />
      {devnet && DevEscrowPanel && (
        <Suspense fallback={null}>
          <DevEscrowPanel />
        </Suspense>
      )}
    </AppErrorBoundary>,
  );
}

void start();
