import type {
  CreditCheckOutcome,
  InviteValidationReport,
  LauncherNetworkHealth,
  LauncherStatusSnapshot,
  ServiceConnectionDescriptor,
  ServiceStatusRecord,
  StandaloneLauncherBridge,
  StandaloneRuntimeSession,
} from './walletConnectionTypes';

declare global {
  interface Window {
    __HH_LAUNCHER_BRIDGE__?: StandaloneLauncherBridge;
  }
}

const META_NAME = 'hh-launcher-nonce';

export function readLauncherNonce(): string | null {
  if (typeof document === 'undefined') return null;
  const meta = document.querySelector(`meta[name="${META_NAME}"]`);
  const content = meta?.getAttribute('content')?.trim();
  return content || null;
}

async function postBridge<T>(nonce: string, endpoint: string, body?: unknown): Promise<T> {
  const res = await fetch(`/__hh_launcher/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-HH-Launcher-Nonce': nonce,
    },
    body: body === undefined ? '{}' : JSON.stringify(body),
  });
  const payload = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(payload.error || `Launcher request failed (${res.status}).`);
  }
  return payload;
}

async function getBridge<T>(nonce: string, endpoint: string): Promise<T> {
  const res = await fetch(`/__hh_launcher/${endpoint}`, {
    method: 'GET',
    headers: {
      'X-HH-Launcher-Nonce': nonce,
    },
    cache: 'no-store',
  });
  const payload = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(payload.error || `Launcher request failed (${res.status}).`);
  }
  return payload;
}

/**
 * Resolves the privileged local launcher bridge if running inside:
 * 1. A Holochain Launcher shell injecting `window.__HH_LAUNCHER_BRIDGE__`, or
 * 2. The HoloHomes Standalone Launcher (`standalone/server.ts`) injecting `<meta name="hh-launcher-nonce">`.
 *
 * Returns `null` in plain Vite dev, static browser previews, and `hc-spin` without Unyt bridge.
 */
export function detectLauncherBridge(): StandaloneLauncherBridge | null {
  if (typeof window === 'undefined') return null;
  if (window.__HH_LAUNCHER_BRIDGE__) {
    return window.__HH_LAUNCHER_BRIDGE__;
  }
  const nonce = readLauncherNonce();
  if (!nonce) return null;

  return {
    getStatus: () => getBridge<LauncherStatusSnapshot>(nonce, 'status'),
    setIdentity: input => postBridge<LauncherStatusSnapshot>(nonce, 'identity', input),
    validateInvite: rawInvite => postBridge<InviteValidationReport>(nonce, 'invite/validate', { rawInvite }),
    provision: input => postBridge<LauncherStatusSnapshot>(nonce, 'provision', input),
    issueRuntimeSession: () => postBridge<StandaloneRuntimeSession>(nonce, 'session'),
    runCreditCheck: () => postBridge<CreditCheckOutcome>(nonce, 'credit-check'),
    reconnect: () => postBridge<LauncherStatusSnapshot>(nonce, 'reconnect'),
    listServices: () => getBridge<ServiceStatusRecord[]>(nonce, 'services'),
    refreshServices: () => postBridge<ServiceStatusRecord[]>(nonce, 'services/refresh'),
    connectService: serviceId => postBridge<ServiceConnectionDescriptor>(nonce, 'services/connect', { serviceId }),
    getNetworkHealth: websocketConnected => getBridge<LauncherNetworkHealth>(nonce, `network?ws=${websocketConnected ? 1 : 0}`),
  };
}
