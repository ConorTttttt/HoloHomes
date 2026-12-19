/**
 * Connection to the HoloHomes Test escrow: the HoloHomes cell (for terms and booking events) and
 * the same agent's Unyt cell (for the Smart Agreement, parked payments and the HHT ledger).
 *
 * Today this is only wired up on the local devnet (`?devnet=<agent>` in a dev build): the hApp
 * that hc-spin launches does not include Unyt, and nothing here is available in production builds.
 */
import { AppWebsocket, decodeHashFromBase64, setSigningCredentials, type AppClient } from '@holochain/client';
import { setExpectedMediaDnaHash } from '../features/media/shared/mediaRole';
import { HoloHomesClient, type EscrowService, type EscrowServiceView } from '../../../unyt/lib/escrow.ts';
import { UnytClient, b64, raw } from '../../../unyt/lib/transactor.ts';
import { sharedWriteLanes } from '../../../unyt/lib/writeLane.ts';
import { latestPriceSheet, parsePrice } from '../../../unyt/lib/price-oracle.ts';
import { setLiveHfRate } from '../lib/currency.ts';
import { detectLauncherBridge } from '../features/wallet/launcherBridge.ts';
import type { StandaloneRuntimeSession } from '../features/wallet/walletConnectionTypes.ts';

export type DevnetCell = {
  role: string;
  cellId: [string, string];
  capSecret: number[];
  signingKey: number[];
  keyPair: { publicKey: number[]; privateKey: number[] };
};
export type DevnetApp = { appId: string; token: number[]; cells: DevnetCell[] };
export type DevnetAgent = { pubKey: string; holohomes?: DevnetApp; unyt?: DevnetApp };
export type DevnetInfo = {
  appPort: number;
  network: {
    name: string;
    /** One HHT unit per listing currency; `index` is its Unyt unit-map key. */
    currencies: { symbol: string; fiat: string; index: string; name: string; testOnly: boolean }[];
    unytDnaHash: string;
    globalDefinition: string;
    codeTemplate: string;
    /** Listing currency → EscrowService hash. */
    escrowServices: Record<string, string>;
    executor: string;
    exampleListing: string;
  };
  agents: Record<string, DevnetAgent>;
};

export type EscrowSession = {
  agentName: string;
  me: string;
  hh: HoloHomesClient;
  unyt: UnytClient;
  /** Any of the executor's services (they share the template and global definition). */
  service: EscrowService;
  /** The executor's services, one per escrow currency. */
  services: EscrowServiceView[];
  devnet: DevnetInfo;
};

let devnetAgent: { name: string; info: DevnetInfo } | null = null;
let standaloneRuntime: StandaloneRuntimeSession | null = null;
let session: Promise<EscrowSession | null> | null = null;
let activeClients: AppClient[] = [];

/** The devnet agent this dev session runs as, if any. */
export const currentDevnet = () => devnetAgent;

/** The standalone participant runtime session active in memory, if any. */
export const currentStandaloneSession = () => standaloneRuntime;

export type EscrowSessionOrigin = 'devnet' | 'standalone' | 'none';

export function getSessionOrigin(): EscrowSessionOrigin {
  if (devnetAgent) return 'devnet';
  if (standaloneRuntime) return 'standalone';
  return 'none';
}

export function getSessionNetworkMeta(): {
  origin: EscrowSessionOrigin;
  agentName: string | null;
  me: string | null;
  networkName: string | null;
  currencies: DevnetInfo['network']['currencies'];
  testNetwork: boolean;
} {
  if (devnetAgent) {
    const agent = devnetAgent.info.agents[devnetAgent.name];
    return {
      origin: 'devnet',
      agentName: devnetAgent.name,
      me: agent?.pubKey ?? null,
      networkName: devnetAgent.info.network.name,
      currencies: devnetAgent.info.network.currencies,
      testNetwork: devnetAgent.info.network.currencies.some(c => c.testOnly),
    };
  }
  if (standaloneRuntime) {
    return {
      origin: 'standalone',
      agentName: standaloneRuntime.agentName,
      me: standaloneRuntime.me,
      networkName: standaloneRuntime.network.name,
      currencies: standaloneRuntime.network.currencies,
      testNetwork: standaloneRuntime.network.currencies.some(c => c.testOnly),
    };
  }
  return {
    origin: 'none',
    agentName: null,
    me: null,
    networkName: null,
    currencies: [],
    testNetwork: false,
  };
}

/** Clears cached escrow WebSocket clients so the next read re-establishes fresh connections. */
export function resetEscrowSession(): void {
  session = null;
  const toClose = activeClients;
  activeClients = [];
  for (const client of toClose) {
    try {
      const maybeClose = (client as unknown as { client?: { close?: () => Promise<void> | void } }).client?.close;
      if (typeof maybeClose === 'function') void maybeClose.call((client as unknown as { client: unknown }).client);
    } catch {
      /* ignore close errors */
    }
  }
}

function authorise(app: DevnetApp) {
  for (const cell of app.cells) {
    setSigningCredentials([decodeHashFromBase64(cell.cellId[0]), decodeHashFromBase64(cell.cellId[1])], {
      capSecret: Uint8Array.from(cell.capSecret),
      signingKey: Uint8Array.from(cell.signingKey),
      keyPair: {
        publicKey: Uint8Array.from(cell.keyPair.publicKey),
        privateKey: Uint8Array.from(cell.keyPair.privateKey),
        keyType: 'ed25519',
      } as never,
    });
  }
}

/**
 * Authorises ephemeral zome-call credentials strictly in browser JS memory (never localStorage).
 * Exported so optional service connectors (e.g. a future Holochain-cell media service) can
 * reuse the same in-memory credential boundary.
 */
export function authoriseRuntimeAppPayload(app: DevnetApp): void {
  authorise(app);
}

/**
 * Activates a provisioned standalone participant session strictly in memory (never persisted
 * in browser storage) and configures `window.__HC_LAUNCHER_ENV__` for `HolochainAdapter`.
 */
export function activateStandaloneSession(runtime: StandaloneRuntimeSession): void {
  resetEscrowSession();
  authorise(runtime.holohomes);
  authorise(runtime.unyt);
  // Authorise any optional Holochain-cell services independently so an optional service error
  // can never prevent HoloHomes or Unyt wallet session activation.
  for (const svc of runtime.services ?? []) {
    if (!svc.holochainApp) continue;
    try {
      authorise(svc.holochainApp);
    } catch (err) {
      console.warn(`Optional service "${svc.serviceId}" credential setup skipped:`, err);
    }
  }
  if (typeof window !== 'undefined') {
    window.__HC_LAUNCHER_ENV__ = {
      APP_INTERFACE_PORT: runtime.appPort,
      INSTALLED_APP_ID: runtime.holohomes.appId,
      APP_INTERFACE_TOKEN: runtime.holohomes.token,
    };
  }
  // The media cell this community expects: a different one (another version or seed) is never used.
  setExpectedMediaDnaHash(runtime.network.media?.dnaHash ?? null);
  standaloneRuntime = runtime;
}

export function clearStandaloneSession(): void {
  resetEscrowSession();
  standaloneRuntime = null;
}

/**
 * Restores an already-provisioned standalone session from the local launcher bridge on app
 * startup / reload so persisted participants retain their identity with zero URL parameters.
 */
export async function restorePersistedStandaloneSession(): Promise<boolean> {
  const bridge = detectLauncherBridge();
  if (!bridge) return false;
  const status = await bridge.getStatus();
  if (!status.hasProvisionedWallet) return false;
  const runtime = await bridge.issueRuntimeSession();
  activateStandaloneSession(runtime);
  return true;
}

/**
 * Dev builds only: with `?devnet=<agent>` in the URL, run the app as that devnet agent by
 * providing the launcher environment the existing adapter already understands. Returns false
 * (and changes nothing) otherwise.
 */
export async function bootstrapDevnet(): Promise<boolean> {
  if (!import.meta.env.DEV) return false;
  const name = new URLSearchParams(window.location.search).get('devnet');
  if (!name) return false;
  const res = await fetch('/@holohomes-devnet/devnet.json');
  if (!res.ok) throw new Error('No running devnet: start it with `npm run devnet -w unyt`.');
  const info = (await res.json()) as DevnetInfo;
  const agent = info.agents[name];
  if (!agent?.holohomes) throw new Error(`Unknown devnet agent "${name}" (try guest, host or holohomes-ops)`);
  authorise(agent.holohomes);
  if (agent.unyt) authorise(agent.unyt);
  window.__HC_LAUNCHER_ENV__ = {
    APP_INTERFACE_PORT: info.appPort,
    INSTALLED_APP_ID: agent.holohomes.appId,
    APP_INTERFACE_TOKEN: agent.holohomes.token,
  };
  devnetAgent = { name, info };
  return true;
}

async function connect(port: number, token: number[]): Promise<AppClient> {
  return AppWebsocket.connect({ url: new URL(`ws://127.0.0.1:${port}`), token, defaultTimeout: 120_000 });
}

/** The escrow session, or null when no Unyt connection is configured. */
export function getEscrowSession(opts?: { forceReconnect?: boolean }): Promise<EscrowSession | null> {
  if (opts?.forceReconnect) {
    resetEscrowSession();
  }
  if (session) return session;
  session = (async () => {
    if (opts?.forceReconnect && import.meta.env.DEV && devnetAgent) {
      await bootstrapDevnet();
    } else if (opts?.forceReconnect && standaloneRuntime) {
      await restorePersistedStandaloneSession().catch(() => false);
    }

    const dn = devnetAgent;
    if (dn) {
      const agent = dn.info.agents[dn.name];
      if (!agent.holohomes || !agent.unyt) return null;
      const hhClient = await connect(dn.info.appPort, agent.holohomes.token);
      const unytClient = await connect(dn.info.appPort, agent.unyt.token);
      activeClients = [hhClient, unytClient];
      const hh = new HoloHomesClient(hhClient);
      const unyt = new UnytClient(unytClient);
      // This page's writes to each chain go one at a time, the person's before background work.
      hh.writeLanes = sharedWriteLanes;
      unyt.writeLanes = sharedWriteLanes;
      const services = (await hh.getEscrowServices()).filter(
        s => s.service.code_template === dn.info.network.codeTemplate && b64(s.executor) === dn.info.network.executor,
      );
      const view = services[0];
      if (!view) return null;
      return {
        agentName: dn.name,
        me: agent.pubKey,
        hh,
        unyt,
        service: view.service,
        services,
        devnet: dn.info,
      };
    }

    const st = standaloneRuntime;
    if (!st) return null;
    const hhClient = await connect(st.appPort, st.holohomes.token);
    const unytClient = await connect(st.appPort, st.unyt.token);
    activeClients = [hhClient, unytClient];
    const hh = new HoloHomesClient(hhClient);
    const unyt = new UnytClient(unytClient);
    // Preserve Alpha 1.1 per-cell write serialisation across standalone wallet and booking writes.
    hh.writeLanes = sharedWriteLanes;
    unyt.writeLanes = sharedWriteLanes;

    let services: EscrowServiceView[] = [];
    try {
      const liveServices = await Promise.race([
        hh.getEscrowServices(),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 10_000)),
      ]);
      if (liveServices) {
        services = liveServices.filter(
          s => s.service.code_template === st.network.codeTemplate && b64(s.executor) === st.network.executor,
        );
      }
    } catch {
      services = [];
    }
    if (services.length === 0) {
      // Confirm the local Unyt cell is actually running before falling back to persisted network metadata
      // while kitsune2 finishes re-discovering peers after a node restart.
      await unyt.whoami();
      const executorBytes = raw(st.network.executor);
      services = st.network.currencies
        .filter(c => Boolean(st.network.escrowServices[c.fiat]))
        .map(c => ({
          service_hash: raw(st.network.escrowServices[c.fiat]),
          executor: executorBytes,
          service: {
            name: `HoloHomes Test escrow in ${c.symbol} (trusted test executor)`,
            unyt_dna_hash: st.network.unytDnaHash,
            code_template: st.network.codeTemplate,
            global_definition: st.network.globalDefinition,
            currency: c.symbol,
            unit_index: Number(c.index),
            fee_receiver: executorBytes,
            service_fee: '5',
            deposit_nights: 1,
            test_network: Boolean(c.testOnly),
          },
        }));
    }
    const view = services[0];
    if (!view) return null;
    const networkMeta: DevnetInfo = {
      appPort: st.appPort,
      network: {
        ...st.network,
        exampleListing: '',
      },
      agents: {},
    };
    return {
      agentName: st.agentName,
      me: st.me,
      hh,
      unyt,
      service: view.service,
      services,
      devnet: networkMeta,
    };
  })().catch(err => {
    console.warn('HoloHomes escrow unavailable:', err);
    resetEscrowSession();
    return null;
  });
  return session;
}

/**
 * Loads the pricing oracle's latest sheet into the app-wide HF rate (Explore, listing cards,
 * listing detail), so they use the same rate as the escrow's reference price. Without a sheet
 * the app keeps its indicative rate. Refreshes every `refreshMs`.
 *
 * DEMO PRICING: the sheet holds the HOT token price from CoinGecko, a stand-in for HoloFuel.
 * TODO(release): replace with actual HoloFuel pricing.
 */
export async function loadDemoHfRate(refreshMs = 60_000): Promise<void> {
  const refresh = async () => {
    const s = await getEscrowSession();
    if (!s) return;
    const sheet = await latestPriceSheet(s.unyt);
    const gbp = sheet?.data.prices.GBP;
    if (!sheet || !gbp || parsePrice(gbp) <= 0n) return;
    setLiveHfRate({
      hfPerGbp: 1 / Number(gbp),
      unitPriceGbp: gbp,
      source: sheet.data.source,
      publishedAt: sheet.publishedAt,
    });
  };
  const safe = () => refresh().catch(err => console.warn('HF rate refresh failed', err));
  setInterval(safe, refreshMs);
  await safe();
}
