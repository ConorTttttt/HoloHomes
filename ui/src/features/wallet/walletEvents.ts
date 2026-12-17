type WalletMutationListener = (reason: string) => void;

const listeners = new Set<WalletMutationListener>();

/** Notifies mounted wallet views/hooks that a booking, escrow, or receipt state changed. */
export function notifyWalletMutation(reason: string): void {
  for (const listener of listeners) {
    try {
      listener(reason);
    } catch {
      /* isolate listener errors */
    }
  }
}

export function subscribeWalletMutation(listener: WalletMutationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
