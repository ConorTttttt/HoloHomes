import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ApplicationServiceRegistry } from '../runtime/serviceRegistry';
import { deriveConnectionDiagnostics, WalletConnectionService } from './walletConnectionService';
import type {
  ConnectionDiagnosticsSnapshot,
  CreditCheckOutcome,
  InviteValidationReport,
  ServiceStatusRecord,
  WalletConnectionStatusSnapshot,
} from './walletConnectionTypes';
import type { WalletSnapshot } from './walletTypes';

export interface UseWalletConnectionOptions {
  walletSnapshot: WalletSnapshot | null;
  adapterError: string | null;
  isStale: boolean;
  onboardingInterrupted: boolean;
  flowstaVerified?: boolean;
  onSessionActivated?: () => Promise<void> | void;
}

export interface UseWalletConnectionResult {
  connection: WalletConnectionStatusSnapshot;
  diagnostics: ConnectionDiagnosticsSnapshot;
  serviceRegistry: ApplicationServiceRegistry;
  busy: boolean;
  detect: () => Promise<WalletConnectionStatusSnapshot>;
  setIdentity: (handle: string, displayName?: string) => Promise<WalletConnectionStatusSnapshot>;
  validateInvite: (rawInvite: string) => Promise<InviteValidationReport>;
  provisionAndConnect: (input: {
    rawInvite: string;
    handle?: string;
    displayName?: string;
  }) => Promise<WalletConnectionStatusSnapshot>;
  requestTestCredits: () => Promise<CreditCheckOutcome>;
  reconnect: () => Promise<WalletConnectionStatusSnapshot>;
  refreshServices: () => Promise<ServiceStatusRecord[]>;
}

export function useWalletConnection(options: UseWalletConnectionOptions): UseWalletConnectionResult {
  const {
    walletSnapshot,
    adapterError,
    isStale,
    onboardingInterrupted,
    flowstaVerified,
    onSessionActivated,
  } = options;
  const serviceRef = useRef<WalletConnectionService | null>(null);
  if (!serviceRef.current) {
    serviceRef.current = new WalletConnectionService();
  }
  const service = serviceRef.current;

  const [connection, setConnection] = useState<WalletConnectionStatusSnapshot>(() => service.getSnapshot());
  const [busy, setBusy] = useState(false);
  const onActivatedRef = useRef(onSessionActivated);
  onActivatedRef.current = onSessionActivated;

  useEffect(() => {
    const unsub = service.subscribe(setConnection);
    void service.detect();
    return unsub;
  }, [service]);

  const detect = useCallback(async () => {
    setBusy(true);
    try {
      return await service.detect();
    } finally {
      setBusy(false);
    }
  }, [service]);

  const setIdentity = useCallback(
    async (handle: string, displayName?: string) => {
      setBusy(true);
      try {
        return await service.setParticipantIdentity(handle, displayName);
      } finally {
        setBusy(false);
      }
    },
    [service],
  );

  const validateInvite = useCallback(
    (rawInvite: string) => service.validateInvitation(rawInvite),
    [service],
  );

  const provisionAndConnect = useCallback(
    async (input: { rawInvite: string; handle?: string; displayName?: string }) => {
      setBusy(true);
      try {
        const next = await service.provisionAndConnect(input);
        if (next.state === 'Connected' || next.state === 'Synchronising') {
          await onActivatedRef.current?.();
        }
        return next;
      } finally {
        setBusy(false);
      }
    },
    [service],
  );

  const requestTestCredits = useCallback(async () => {
    setBusy(true);
    try {
      const outcome = await service.requestTestCredits();
      if (outcome.creditStatus === 'active') {
        await onActivatedRef.current?.();
      }
      return outcome;
    } finally {
      setBusy(false);
    }
  }, [service]);

  const reconnect = useCallback(async () => {
    setBusy(true);
    try {
      const next = await service.reconnect();
      if (next.state === 'Connected' || next.state === 'Synchronising') {
        await onActivatedRef.current?.();
      }
      return next;
    } finally {
      setBusy(false);
    }
  }, [service]);

  const refreshServices = useCallback(async () => {
    return service.refreshServices();
  }, [service]);

  const diagnostics = useMemo(
    () =>
      deriveConnectionDiagnostics({
        connection,
        walletSnapshot,
        adapterError,
        isStale,
        onboardingInterrupted,
        services: connection.services,
        flowstaVerified,
      }),
    [connection, walletSnapshot, adapterError, isStale, onboardingInterrupted, flowstaVerified],
  );

  return {
    connection,
    diagnostics,
    serviceRegistry: service.getServiceRegistry(),
    busy,
    detect,
    setIdentity,
    validateInvite,
    provisionAndConnect,
    requestTestCredits,
    reconnect,
    refreshServices,
  };
}
