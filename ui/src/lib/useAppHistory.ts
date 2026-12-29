import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

type Entry<T> = { idx: number; place: T };

/**
 * Makes the phone's back button (or gesture) move through the app instead of leaving it.
 *
 * Each distinct `place` becomes one browser history entry. `onRestore` puts the app back at an
 * earlier place, and `closeOverlay` may close an open sheet instead (return true when it did).
 */
export function useAppHistory<T>(
  place: T,
  onRestore: (place: T) => void,
  closeOverlay: () => boolean,
): { goBack: () => boolean } {
  const key = JSON.stringify(place);
  const current = useRef<Entry<T> | null>(null);
  const currentKey = useRef<string | null>(null);
  const handlers = useRef({ onRestore, closeOverlay });

  useLayoutEffect(() => {
    handlers.current = { onRestore, closeOverlay };
  });

  useEffect(() => {
    if (key === currentKey.current) return;
    const entry: Entry<T> = { idx: (current.current?.idx ?? -1) + 1, place: JSON.parse(key) as T };
    if (current.current === null) window.history.replaceState({ hhPlace: entry }, '');
    else window.history.pushState({ hhPlace: entry }, '');
    current.current = entry;
    currentKey.current = key;
  }, [key]);

  useEffect(() => {
    // The app restores scroll positions itself; the browser's guess would arrive later and undo it.
    window.history.scrollRestoration = 'manual';
    const handlePop = (e: PopStateEvent) => {
      const entry = (e.state as { hhPlace?: Entry<T> } | null)?.hhPlace;
      if (!entry || !current.current) return;
      const goingBack = entry.idx < current.current.idx;
      if (goingBack && handlers.current.closeOverlay()) {
        window.history.pushState({ hhPlace: current.current }, '');
        return;
      }
      current.current = entry;
      currentKey.current = JSON.stringify(entry.place);
      handlers.current.onRestore(entry.place);
    };
    window.addEventListener('popstate', handlePop);
    return () => window.removeEventListener('popstate', handlePop);
  }, []);

  const goBack = useCallback(() => {
    if (!current.current || current.current.idx === 0) return false;
    window.history.back();
    return true;
  }, []);

  return { goBack };
}
