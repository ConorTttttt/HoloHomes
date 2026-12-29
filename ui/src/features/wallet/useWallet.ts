import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isHolochainLauncherEnv,
  type ActionHash,
  type BookingView,
  type Listing,
  type ListingPhoto,
} from '../../adapters';
import { currentDevnet, currentStandaloneSession, resetEscrowSession } from '../../unyt/session';
import { detectLauncherBridge } from './launcherBridge';
import { notifyWalletMutation, subscribeWalletMutation } from './walletEvents';
import { WALLET_FIXTURE_LIST } from './walletFixtures';
import { collectIncomingPayouts, loadWalletSnapshot } from './walletService';
import type {
  PayoutCollectionProgress,
  PayoutCollectionResult,
  WalletFixtureId,
  WalletSnapshot,
} from './walletTypes';

const STALE_AFTER_MS = 60_000;
const POLL_ACTIVE_IN_FLIGHT_MS = 5_000;
const POLL_ACTIVE_IDLE_MS = 30_000;
const POLL_BG_IN_FLIGHT_MS = 10_000;

function readInitialMockScenario(allowMock: boolean): WalletFixtureId | null {
  if (!allowMock || typeof window === 'undefined') return null;
  const param = new URLSearchParams(window.location.search).get('walletScenario');
  if (!param) return null;
  return WALLET_FIXTURE_LIST.some(f => f.id === param) ? (param as WalletFixtureId) : null;
}

export interface UseWalletOptions {
  agentKey: string;
  guestBookings: BookingView[];
  hostBookings: BookingView[];
  listingsByHash: Record<ActionHash, Listing>;
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  /** Enables background refresh polling when wallet view is active. */
  active?: boolean;
  /** Optional callback to re-fetch HoloHomes bookings before refreshing wallet state. */
  onRefreshBookings?: () => Promise<void>;
}

export interface UseWalletResult {
  snapshot: WalletSnapshot | null;
  isLoading: boolean;
  isRefreshing: boolean;
  isStale: boolean;
  canUseMockScenarios: boolean;
  mockScenarioId: WalletFixtureId | null;
  isCollectingPayouts: boolean;
  collectionProgress: PayoutCollectionProgress | null;
  lastCollectionResult: PayoutCollectionResult | null;
  setMockScenarioId: (scenario: WalletFixtureId | null) => void;
  refresh: (opts?: { forceReconnect?: boolean; syncBookings?: boolean }) => Promise<void>;
  collectPayouts: () => Promise<PayoutCollectionResult | null>;
}

export function useWallet(options: UseWalletOptions): UseWalletResult {
  const {
    agentKey,
    guestBookings,
    hostBookings,
    listingsByHash,
    photosByHash,
    active = false,
    onRefreshBookings,
  } = options;

  const canUseMockScenarios =
    !isHolochainLauncherEnv() &&
    !currentDevnet() &&
    !currentStandaloneSession() &&
    !detectLauncherBridge();
  const [mockScenarioId, setMockScenarioIdState] = useState<WalletFixtureId | null>(() =>
    readInitialMockScenario(canUseMockScenarios),
  );
  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isStale, setIsStale] = useState<boolean>(false);
  const [isCollectingPayouts, setIsCollectingPayouts] = useState<boolean>(false);
  const [collectionProgress, setCollectionProgress] = useState<PayoutCollectionProgress | null>(null);
  const [lastCollectionResult, setLastCollectionResult] = useState<PayoutCollectionResult | null>(null);

  const inFlightRef = useRef<Promise<void> | null>(null);
  const pendingFollowUpRef = useRef<boolean>(false);
  const collectingRef = useRef<boolean>(false);
  const requestGenRef = useRef(0);
  const agentGenRef = useRef(0);
  const prevAgentRef = useRef<string>(agentKey);
  const loadedAgentRef = useRef<string | null>(null);
  const snapshotRef = useRef<WalletSnapshot | null>(null);
  snapshotRef.current = snapshot;
  const refreshBookingsRef = useRef(onRefreshBookings);
  refreshBookingsRef.current = onRefreshBookings;

  // Immediately clear any previous user's wallet data on identity/session switch
  useEffect(() => {
    if (prevAgentRef.current !== agentKey) {
      prevAgentRef.current = agentKey;
      loadedAgentRef.current = null;
      requestGenRef.current += 1;
      agentGenRef.current += 1;
      inFlightRef.current = null;
      pendingFollowUpRef.current = false;
      collectingRef.current = false;
      setSnapshot(null);
      setIsStale(false);
      setIsRefreshing(false);
      setIsLoading(true);
      setIsCollectingPayouts(false);
      setCollectionProgress(null);
      setLastCollectionResult(null);
    }
  }, [agentKey]);

  const setMockScenarioId = useCallback(
    (scenario: WalletFixtureId | null) => {
      if (!canUseMockScenarios) return;
      setMockScenarioIdState(scenario);
    },
    [canUseMockScenarios],
  );

  const refresh = useCallback(
    async (opts?: { forceReconnect?: boolean; syncBookings?: boolean }) => {
      if (!agentKey) {
        loadedAgentRef.current = null;
        setSnapshot(null);
        setIsLoading(false);
        setIsRefreshing(false);
        return;
      }

      if (opts?.forceReconnect) {
        resetEscrowSession();
      }
      if (opts?.syncBookings && refreshBookingsRef.current) {
        await refreshBookingsRef.current().catch(() => {});
      }

      // Prevent overlapping refresh requests; remember if a mutation occurred mid-flight
      if (inFlightRef.current) {
        pendingFollowUpRef.current = true;
        return inFlightRef.current;
      }

      const gen = ++requestGenRef.current;
      const isInitial = loadedAgentRef.current !== agentKey;
      if (isInitial) {
        setIsLoading(true);
      } else {
        setIsRefreshing(true);
      }

      let task: Promise<void> = Promise.resolve();
      task = (async () => {
        try {
          const next = await loadWalletSnapshot({
            agentKey,
            guestBookings,
            hostBookings,
            listingsByHash,
            photosByHash,
            mockScenarioId: canUseMockScenarios ? mockScenarioId : null,
            allowMock: canUseMockScenarios,
          });
          if (gen !== requestGenRef.current) return;
          loadedAgentRef.current = agentKey;
          setSnapshot(next);
          setIsStale(next.status === 'error' || next.status === 'disconnected');
        } finally {
          if (gen === requestGenRef.current) {
            setIsLoading(false);
            setIsRefreshing(false);
          }
          if (inFlightRef.current === task) {
            inFlightRef.current = null;
          }
          if (pendingFollowUpRef.current && gen === requestGenRef.current) {
            pendingFollowUpRef.current = false;
            void refresh();
          }
        }
      })();

      inFlightRef.current = task;
      return task;
    },
    [
      agentKey,
      guestBookings,
      hostBookings,
      listingsByHash,
      photosByHash,
      canUseMockScenarios,
      mockScenarioId,
    ],
  );

  const collectPayouts = useCallback(async (): Promise<PayoutCollectionResult | null> => {
    const snap = snapshotRef.current;
    if (!agentKey || !snap || snap.isMockPreview || snap.status !== 'connected') {
      return null;
    }
    if (collectingRef.current || snap.incomingPayouts.length === 0) {
      return null;
    }

    collectingRef.current = true;
    const targets = snap.incomingPayouts;
    const startAgentGen = agentGenRef.current;
    setIsCollectingPayouts(true);
    setLastCollectionResult(null);
    setCollectionProgress({ current: 0, total: targets.length, raveHash: '' });

    try {
      const result = await collectIncomingPayouts({
        agentKey,
        targets,
        onProgress: progress => {
          if (agentGenRef.current === startAgentGen) {
            setCollectionProgress(progress);
          }
        },
      });
      if (agentGenRef.current === startAgentGen) {
        if (refreshBookingsRef.current) {
          await refreshBookingsRef.current().catch(() => {});
        }
        await refresh();
        if (agentGenRef.current === startAgentGen) {
          setLastCollectionResult(result);
          notifyWalletMutation('receipt-collected');
        }
      }
      return result;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err ?? 'Collection failed');
      const fallback: PayoutCollectionResult = {
        attempted: targets.length,
        collected: [],
        skippedAlreadyCollected: [],
        failed: targets.map(t => ({
          raveHash: t.raveHash,
          amount: t.amount,
          currency: t.currency,
          reason,
        })),
      };
      if (agentGenRef.current === startAgentGen) {
        setLastCollectionResult(fallback);
      }
      return fallback;
    } finally {
      collectingRef.current = false;
      if (agentGenRef.current === startAgentGen) {
        setIsCollectingPayouts(false);
        setCollectionProgress(null);
      }
    }
  }, [agentKey, refresh]);

  // Initial & reactive booking-change refresh
  useEffect(() => {
    void refresh();
  }, [agentKey, mockScenarioId, guestBookings, hostBookings, refresh]);

  // React to wallet/escrow mutations across Trips, Hosting, and EscrowPanel
  useEffect(() => {
    return subscribeWalletMutation(reason => {
      if (reason === 'receipt-collected') return; // collectPayouts already refreshes directly
      void refresh();
    });
  }, [refresh]);

  const hasInFlight = Boolean(
    snapshot &&
      !snapshot.isMockPreview &&
      (snapshot.incomingPayouts.length > 0 ||
        snapshot.escrowItems.some(
          item =>
            item.paymentStatus === 'AuthorisationPending' ||
            item.paymentStatus === 'SettlementPending' ||
            item.lifecycle.status === 'CancellationPending' ||
            item.lifecycle.awaiting_executor,
        )),
  );

  // Bounded, visibility-aware polling + stale detection
  useEffect(() => {
    if (!agentKey) return;
    const pollIntervalMs = active
      ? hasInFlight
        ? POLL_ACTIVE_IN_FLIGHT_MS
        : POLL_ACTIVE_IDLE_MS
      : hasInFlight
        ? POLL_BG_IN_FLIGHT_MS
        : 0;

    let pollTimer: number | null = null;
    if (pollIntervalMs > 0 && typeof document !== 'undefined') {
      pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void refresh();
        }
      }, pollIntervalMs);
    }

    const staleTimer = window.setInterval(() => {
      const refAt = snapshotRef.current?.lastRefreshedAt;
      if (refAt && Date.now() - refAt > STALE_AFTER_MS) {
        setIsStale(true);
      }
    }, 15_000);

    return () => {
      if (pollTimer !== null) window.clearInterval(pollTimer);
      window.clearInterval(staleTimer);
    };
  }, [agentKey, active, hasInFlight, refresh]);

  // Refresh on tab visibility restore or network reconnection
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const snap = snapshotRef.current;
      const stale = Boolean(snap?.lastRefreshedAt && Date.now() - snap.lastRefreshedAt > STALE_AFTER_MS);
      if (active || hasInFlight || stale || snap?.status === 'error' || snap?.status === 'disconnected') {
        void refresh({
          forceReconnect: snap?.status === 'error' || snap?.status === 'disconnected',
        });
      }
    };
    const onOnline = () => {
      const snap = snapshotRef.current;
      const needsReconnect = snap?.status === 'error' || snap?.status === 'disconnected';
      void refresh({ forceReconnect: needsReconnect });
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [active, hasInFlight, refresh]);

  return {
    snapshot,
    isLoading,
    isRefreshing,
    isStale,
    canUseMockScenarios,
    mockScenarioId,
    isCollectingPayouts,
    collectionProgress,
    lastCollectionResult,
    setMockScenarioId,
    refresh,
    collectPayouts,
  };
}
