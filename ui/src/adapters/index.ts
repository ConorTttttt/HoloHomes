import { MockHolochainAdapter } from './MockHolochainAdapter';
import { buildEmptyMockState } from './seedData';
import type { HoloHomesAdapter } from './HoloHomesAdapter';

export * from './HoloHomesAdapter';
export * from './privateLocation';
export { MockHolochainAdapter } from './MockHolochainAdapter';

/**
 * Exact runtime environment shape injected by Holochain Launcher / `hc-spin`
 * (mirrored 1-to-1 from ui/src/api.ts).
 */
export type HolochainLauncherEnv = {
  APP_INTERFACE_PORT: number;
  INSTALLED_APP_ID: string;
  APP_INTERFACE_TOKEN: number[];
};

declare global {
  interface Window {
    __HC_LAUNCHER_ENV__?: HolochainLauncherEnv;
  }
}

export type HolochainAdapterConnector = (
  launcherEnv: HolochainLauncherEnv,
) => Promise<HoloHomesAdapter>;

export type CreateAdapterOptions = {
  /** Override launcher environment detection (useful in tests). */
  launcherEnv?: HolochainLauncherEnv | null;
  /** Optional connector override for live Holochain conductor wiring. */
  holochainConnector?: HolochainAdapterConnector | null;
  /** Passed to MockHolochainAdapter when falling back to browser mode. */
  persistMockState?: boolean;
};

const defaultHolochainConnector: HolochainAdapterConnector = async () => {
  const { HolochainAdapter } = await import('./HolochainAdapter');
  return HolochainAdapter.connect();
};

let registeredHolochainConnector: HolochainAdapterConnector | null = defaultHolochainConnector;
let activeAdapter: HoloHomesAdapter | null = null;

export function registerHolochainAdapterConnector(
  connector: HolochainAdapterConnector | null,
): void {
  registeredHolochainConnector = connector;
}

export function isHolochainLauncherEnv(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__HC_LAUNCHER_ENV__);
}

async function connectHolochainAdapter(
  launcherEnv: HolochainLauncherEnv,
  connectorOverride?: HolochainAdapterConnector | null,
): Promise<HoloHomesAdapter | null> {
  const connector = connectorOverride !== undefined ? connectorOverride : registeredHolochainConnector;
  if (!connector) {
    return null;
  }
  return connector(launcherEnv);
}

/**
 * Adapter factory:
 * 1. Checks `window.__HC_LAUNCHER_ENV__` (injected by `hc-spin` / Holochain Launcher).
 * 2. When present, connects to the live Holochain conductor via `HolochainAdapter.connect()`
 *    (or an explicitly overridden connector in tests).
 * 3. Otherwise defaults cleanly to `MockHolochainAdapter` during standard `npm run dev` browser previews.
 */
export async function createHoloHomesAdapter(
  options?: CreateAdapterOptions,
): Promise<HoloHomesAdapter> {
  const env =
    options && 'launcherEnv' in options
      ? options.launcherEnv
      : typeof window !== 'undefined'
        ? window.__HC_LAUNCHER_ENV__
        : undefined;

  if (env) {
    const liveAdapter = await connectHolochainAdapter(env, options?.holochainConnector);
    if (liveAdapter) {
      activeAdapter = liveAdapter;
      return liveAdapter;
    }
  }

  // A real standalone launcher page before its participant session exists: an empty, unpersisted
  // placeholder (never the demo seed listings or their stock photographs).
  if (standaloneLauncherPage()) {
    activeAdapter = new MockHolochainAdapter({ persist: false, initialState: buildEmptyMockState() });
    return activeAdapter;
  }
  const mockAdapter = new MockHolochainAdapter({
    persist: options?.persistMockState,
  });
  activeAdapter = mockAdapter;
  return mockAdapter;
}

/** True on a page served by the HoloHomes Standalone Launcher or Desktop Shell (`__HH_LAUNCHER_BRIDGE__`). */
function standaloneLauncherPage(): boolean {
  if (typeof window !== 'undefined' && (window as unknown as { __HH_LAUNCHER_BRIDGE__?: unknown }).__HH_LAUNCHER_BRIDGE__) {
    return true;
  }
  return typeof document !== 'undefined' && Boolean(document.querySelector('meta[name="hh-launcher-nonce"]')?.getAttribute('content'));
}

/**
 * Returns the active adapter instance for React components, lazily instantiating
 * `MockHolochainAdapter` in standard browser mode if called before async initialization.
 */
export function getHoloHomesAdapter(): HoloHomesAdapter {
  if (!activeAdapter) {
    activeAdapter = standaloneLauncherPage()
      ? new MockHolochainAdapter({ persist: false, initialState: buildEmptyMockState() })
      : new MockHolochainAdapter();
  }
  return activeAdapter;
}

export function setActiveHoloHomesAdapter(adapter: HoloHomesAdapter | null): void {
  activeAdapter = adapter;
}
