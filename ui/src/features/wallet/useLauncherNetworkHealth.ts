import { useEffect, useState } from 'react';
import type { LauncherNetworkHealth, StandaloneLauncherBridge } from './walletConnectionTypes';

/** Poll interval while the page is visible, and the ceiling of the backoff after failed checks. */
export const NETWORK_HEALTH_POLL_MS = 5_000;
export const NETWORK_HEALTH_MAX_BACKOFF_MS = 30_000;

/** Pure: the delay before the next check after `failures` consecutive failures (unit-tested). */
export function networkHealthDelay(failures: number): number {
  if (failures <= 0) return NETWORK_HEALTH_POLL_MS;
  return Math.min(NETWORK_HEALTH_POLL_MS * 2 ** failures, NETWORK_HEALTH_MAX_BACKOFF_MS);
}

/**
 * The launcher's view of the distributed network (joined, peers, synchronising, degraded), polled
 * with one request at a time, backing off when the launcher does not answer, paused while the tab
 * is hidden. Null outside the standalone launcher (no bridge) or before the first answer.
 */
export function useLauncherNetworkHealth(bridge: StandaloneLauncherBridge | null, websocketConnected: boolean): LauncherNetworkHealth | null {
  const [health, setHealth] = useState<LauncherNetworkHealth | null>(null);
  useEffect(() => {
    if (!bridge?.getNetworkHealth) {
      setHealth(null);
      return;
    }
    let active = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        timer = setTimeout(tick, NETWORK_HEALTH_POLL_MS);
        return;
      }
      try {
        const h = await bridge.getNetworkHealth!(websocketConnected);
        if (!active) return;
        failures = 0;
        setHealth(h);
      } catch {
        failures++;
      }
      if (active) timer = setTimeout(tick, networkHealthDelay(failures));
    };
    void tick();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [bridge, websocketConnected]);
  return health;
}
