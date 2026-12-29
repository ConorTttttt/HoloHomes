/**
 * Runs HoloHomes in an ordinary browser, phones included, through the Holo Web Conductor (HWC)
 * extension. HWC executes the hApp's own zomes in the page's browser and reaches the network
 * through an H2HC gateway. The setup checks follow Imposter's browser release: verify the hApp
 * checksum, then the installed DNA and identity, then wait for an authenticated gateway session.
 */
import { encodeHashToBase64, type AgentPubKey } from '@holochain/client';
import type { ZomeCaller } from './api';

/** Written next to the built UI by scripts/package-browser.sh. */
export type Deployment = {
  app_id: string;
  happ_sha256: string;
  dna_hash: string;
  gateway_origin: string;
};

type Bytes = Uint8Array | number[] | Record<string, number>;

export type ConnectionStatus = {
  httpHealthy: boolean;
  wsHealthy: boolean;
  authenticated: boolean;
  linkerUrl: string | null;
};

type HwcAppInfo = { status?: string; cells?: [Bytes, Bytes][] };

/** The part of HWC's `window.holochain` that HoloHomes uses. */
export interface HolochainExtension {
  isWebConductor: boolean;
  readonly myPubKey: Bytes | null;
  connect(): Promise<unknown>;
  appInfo(installedAppId?: string): Promise<HwcAppInfo>;
  installApp(request: { bundle: Uint8Array; installedAppId: string }): Promise<unknown>;
  callZome(request: { zome_name: string; fn_name: string; payload: unknown }): Promise<unknown>;
  configureNetwork(config: { linkerUrl: string }): Promise<unknown>;
  getNetworkStatus(): Promise<{ linkerUrl?: string | null; hasSession?: boolean }>;
  getConnectionStatus(): Promise<ConnectionStatus>;
  onConnectionChange(callback: (status: ConnectionStatus) => void): () => void;
}

declare global {
  interface Window {
    holochain?: HolochainExtension;
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The extension injects `window.holochain` shortly after the page starts loading. */
export async function findExtension(timeoutMs = 4000): Promise<HolochainExtension | null> {
  const deadline = Date.now() + timeoutMs;
  while (!window.holochain?.isWebConductor) {
    if (Date.now() > deadline) return null;
    await delay(100);
  }
  return window.holochain;
}

function toBytes(value: Bytes | null | undefined): Uint8Array {
  if (value instanceof Uint8Array) return value;
  return Uint8Array.from(Array.isArray(value) ? value : Object.values(value ?? {}));
}

function hashText(value: Bytes | null | undefined): string {
  const bytes = toBytes(value);
  if (bytes.length !== 39) throw new Error('The extension returned an incomplete Holochain key.');
  return encodeHashToBase64(bytes);
}

const isByte = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255;

/**
 * Extension messaging turns every Uint8Array into a plain array of numbers. No HoloHomes zome
 * returns a list of numbers, so any such array is bytes. Revisit this if one ever does.
 */
export function restoreBytes(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(isByte) ? Uint8Array.from(value) : value.map(restoreBytes);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreBytes(item)]));
}

async function fetchDeployment(): Promise<Deployment> {
  let deployment: Deployment;
  try {
    const response = await fetch(new URL('deployment.json', document.baseURI), { cache: 'no-store' });
    if (!response.ok) throw new Error(String(response.status));
    deployment = await response.json();
  } catch {
    throw new Error('This site has no deployment.json. Its operator needs to finish publishing the app.');
  }
  let gateway: URL;
  try {
    gateway = new URL(deployment.gateway_origin);
  } catch {
    throw new Error('This site has no valid gateway address.');
  }
  const local = gateway.hostname === 'localhost' || gateway.hostname === '127.0.0.1';
  if (gateway.origin !== deployment.gateway_origin || (gateway.protocol !== 'https:' && !local)) {
    throw new Error('This site needs a secure HTTPS gateway.');
  }
  return deployment;
}

async function installedApp(hwc: HolochainExtension, appId: string): Promise<HwcAppInfo | null> {
  try {
    return await hwc.appInfo(appId);
  } catch (error) {
    if (String(error).includes('No hApp installed')) return null;
    throw error;
  }
}

async function install(hwc: HolochainExtension, deployment: Deployment): Promise<HwcAppInfo> {
  const response = await fetch(new URL('holo_airbnb.happ', document.baseURI), { cache: 'no-store' });
  if (!response.ok) throw new Error('The app bundle could not be downloaded.');
  const bundle = new Uint8Array(await response.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bundle));
  const checksum = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (checksum !== deployment.happ_sha256) throw new Error('The app bundle does not match its published checksum.');
  try {
    await hwc.installApp({ bundle, installedAppId: deployment.app_id });
  } catch (error) {
    // HWC gives up waiting after 30 s, but a slow phone may still be finishing the install.
    if (!String(error).includes('Request timeout')) throw error;
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    const info = await installedApp(hwc, deployment.app_id);
    if (info) return info;
    await delay(1000);
  }
  throw new Error('Installing the app took too long. Try again.');
}

async function sessionReady(hwc: HolochainExtension, gateway: string): Promise<boolean> {
  const [connection, network] = await Promise.all([hwc.getConnectionStatus(), hwc.getNetworkStatus()]);
  return (
    connection.linkerUrl === gateway &&
    network.linkerUrl === gateway &&
    connection.authenticated &&
    connection.wsHealthy &&
    !!network.hasSession
  );
}

async function openSession(hwc: HolochainExtension, gateway: string) {
  if (await sessionReady(hwc, gateway)) return;
  await hwc.configureNetwork({ linkerUrl: gateway });
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await sessionReady(hwc, gateway)) return;
    await delay(350);
  }
  const { httpHealthy, wsHealthy } = await hwc.getConnectionStatus();
  throw new Error(
    httpHealthy || wsHealthy
      ? 'The gateway has not admitted this device yet. Send your public key to the operator, then try again.'
      : 'The gateway is unreachable. Check your connection, then try again.',
  );
}

export type BrowserConductor = {
  caller: ZomeCaller;
  /** Reports whether the gateway session is usable, now and on every change. */
  watch(onChange: (online: boolean) => void): void;
};

/** `onStep` receives progress text; `onKey` the device's public key once the extension shares it. */
export async function connectBrowserConductor(
  hwc: HolochainExtension,
  onStep: (text: string) => void,
  onKey: (key: string) => void,
): Promise<BrowserConductor> {
  onStep('Waiting for you to approve this site in the extension…');
  await hwc.connect();
  const key = hashText(hwc.myPubKey);
  onKey(key);

  const deployment = await fetchDeployment();
  let info = await installedApp(hwc, deployment.app_id);
  if (!info) {
    onStep('Installing HoloHomes. This can take a minute on a phone…');
    info = await install(hwc, deployment);
  }
  if (info.status !== 'enabled' || info.cells?.length !== 1) {
    throw new Error('HoloHomes is disabled in the extension. Enable it there, then try again.');
  }
  if (hashText(info.cells[0][0]) !== deployment.dna_hash || hashText(info.cells[0][1]) !== key) {
    throw new Error(
      'The extension has a different version of the app for this site. Remove it in the extension, then try again.',
    );
  }

  const gateway = deployment.gateway_origin;
  onStep('Connecting to the network…');
  await openSession(hwc, gateway);

  const myPubKey: AgentPubKey = toBytes(hwc.myPubKey);
  return {
    caller: {
      myPubKey,
      callZome: async ({ zome_name, fn_name, payload }) =>
        restoreBytes(await hwc.callZome({ zome_name, fn_name, payload })),
    },
    watch(onChange) {
      onChange(true);
      hwc.onConnectionChange((status) =>
        onChange(status.linkerUrl === gateway && status.authenticated && status.wsHealthy),
      );
      // Phones suspend background tabs and drop the gateway socket, so check again on return.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        openSession(hwc, gateway).then(
          () => onChange(true),
          () => onChange(false),
        );
      });
    },
  };
}
