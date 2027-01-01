import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown, List, Map as MapIcon } from 'lucide-react';
import {
  MockHolochainAdapter,
  createHomesDemoAdapter,
  isHolochainLauncherEnv,
  type ActionHash,
  type BookingView,
  type BusyRange,
  type GeoPoint,
  type HomesDemoAdapter,
  type IdentityLink,
  type Listing,
  type ListingCategory,
  type ListingMatch,
  type ListingPhoto,
  type ListingReviews,
  type ListingView,
  type SavedTripList,
  type SearchOutput,
} from './adapters';
import { countNights, formatRangeShort } from './lib/dates';
import { hostAttention, executorDelayMessage, lifecycleOf, transitionMessage, tripGroup } from './lib/bookingLifecycle';
import {
  detectBookingStatusTransitions,
  emptyNotificationState,
  loadAgentNotificationState,
  saveAgentNotificationState,
  type AgentNotificationState,
} from './lib/notifications';
import { toGbp, type CurrencyCode } from './lib/currency';
import {
  DEFAULT_DATE_SEARCH_CONFIG,
  findEarliestOpenWindow,
  sortMatches,
  type DateSearchConfig,
  type OpenWindowMatch,
  SORT_OPTIONS,
  type SortOption,
} from './lib/pricing';
import { useAppHistory } from './lib/useAppHistory';
import { reverseGeocode, type Place } from './lib/geocode';
import { Header, type AppView } from './components/Header';
import { SearchBar } from './components/SearchBar';
import { CategoryRibbon } from './components/CategoryRibbon';
import { FiltersModal, type ExploreFilterState } from './components/FiltersModal';
import { ExploreMap } from './components/ExploreMap';
import { MapErrorBoundary } from './components/ErrorBoundary';
import { ListingCard } from './components/ListingCard';
import { ListingDetail } from './components/ListingDetail';
import { SavedView } from './components/SavedView';
import { SaveToListModal } from './components/SaveToListModal';
import { CompareBar } from './components/CompareBar';
import { CompareModal } from './components/CompareModal';
import { TripsView } from './components/TripsView';
import { MessagesInbox } from './components/MessagesInbox';
import { PrivateConversationDrawer, type OpenConversation } from './components/PrivateConversationDrawer';
import { targetOf, type ConversationSummary } from './adapters/privateMessaging';
import { clearConversationStore } from './lib/messaging/conversationStore';
import { noticeToasts, totalUnread, unreadByBooking } from './lib/messaging/notices';
// Hosting is a separate mode: its dashboard (wizard, pricing manager) loads on first use.
const HostDashboard = lazy(() => import('./components/HostDashboard').then((m) => ({ default: m.HostDashboard })));
import { Footer } from './components/Footer';
import { WalletPage } from './features/wallet/WalletPage';
import { notifyWalletMutation } from './features/wallet/walletEvents';
import { useWallet } from './features/wallet/useWallet';
import { useWalletConnection } from './features/wallet/useWalletConnection';
import { AccountDashboard } from './features/account/AccountDashboard';
import {
  detectDesktopBridge,
  DESKTOP_STARTUP_STAGES,
  type DesktopInfo,
  type DesktopLifecycleSnapshot,
} from './features/desktop/desktopBridge';
import { DesktopStartupScreen } from './features/desktop/DesktopStartupScreen';
import { AboutHomesDemoModal } from './features/desktop/AboutHomesDemoModal';
import {
  applyMockArrivalScenario,
  type MockArrivalScenarioId,
} from './features/privateArrival/mockArrivalFixtures';
import { effectivePublicSearchRadiusKm } from './features/privateArrival/publicPrivacy';
import { sanitizePrivateError } from './features/privateArrival/arrivalHelpers';
import { OnboardingModal } from './features/onboarding/OnboardingModal';
import {
  clearOnboardingProgress,
  defaultOnboardingPreferences,
  defaultOnboardingProgress,
  loadOnboardingPreferences,
  loadOnboardingProgress,
  saveOnboardingPreferences,
  saveOnboardingProgress,
  shouldShowOnboarding,
} from './features/onboarding/onboardingStorage';
import type {
  ExperiencePreference,
  OnboardingPreferences,
  OnboardingProgress,
  OnboardingStepNumber,
} from './features/onboarding/onboardingTypes';

const DEFAULT_CENTER: GeoPoint = { lat: 38.7075, lng: -9.1364 };
const DEFAULT_DESTINATION = 'Lisbon, Portugal';

const DEFAULT_FILTERS: ExploreFilterState = {
  minPriceGbp: 0,
  maxPriceGbp: 400,
  minBedrooms: null,
  amenities: [],
  verifiedHostsOnly: false,
  acceptsHoloFuelOnly: false,
};

/** Where in the app somebody is: one step of the back button. */
type AppPlace = {
  view: AppView;
  map: boolean;
  listing: ActionHash | null;
  preview: boolean;
  returnView: AppView | null;
};

type ToastItem = { id: number; text: string; isError: boolean };

export default function App() {
  const inLauncherEnv = isHolochainLauncherEnv();
  const desktopBridge = useMemo(() => detectDesktopBridge(), []);
  const [desktopLifecycle, setDesktopLifecycle] = useState<DesktopLifecycleSnapshot | null>(null);
  const [desktopInfo, setDesktopInfo] = useState<DesktopInfo | null>(null);
  const [allowDegradedDesktop, setAllowDegradedDesktop] = useState(false);
  const [aboutModalOpen, setAboutModalOpen] = useState(false);
  // Poll only the resolved identity. A placeholder's first poll can overwrite
  // persisted transitions before the real adapter has loaded its bookings.
  const [adapter, setAdapter] = useState<HomesDemoAdapter | null>(null);
  const [adapterAgentVersion, setAdapterAgentVersion] = useState(0);
  const [adapterError, setAdapterError] = useState<string | null>(null);
  const [adapterRetryCount, setAdapterRetryCount] = useState(0);
  const [activeView, setActiveView] = useState<AppView>(() => {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('walletScenario')) {
      return 'wallet';
    }
    return 'explore';
  });
  const [selectedListingHash, setSelectedListingHash] = useState<ActionHash | null>(null);
  const [detailPrefillWindow, setDetailPrefillWindow] = useState<OpenWindowMatch | null>(null);
  const [detailPreviewMode, setDetailPreviewMode] = useState(false);
  const [detailReturnView, setDetailReturnView] = useState<AppView | null>(null);
  const [viewMode, setViewMode] = useState<'split' | 'list'>('split');
  const [mobileMapOpen, setMobileMapOpen] = useState(false);

  // Display currency, named trip lists, and compare state (persisted exclusively via HomesDemoAdapter)
  const [currency, setCurrency] = useState<CurrencyCode>('GBP');
  const [savedTripLists, setSavedTripLists] = useState<SavedTripList[]>([]);
  const [saveModalListingHash, setSaveModalListingHash] = useState<ActionHash | null>(null);
  const [compareHashes, setCompareHashes] = useState<ActionHash[]>([]);
  const [compareModalOpen, setCompareModalOpen] = useState(false);

  // Search, sort, and filter state
  const [destinationLabel, setDestinationLabel] = useState(DEFAULT_DESTINATION);
  const [center, setCenter] = useState<GeoPoint>(DEFAULT_CENTER);
  const [radiusKm, setRadiusKm] = useState<number>(15);
  const [dateConfig, setDateConfig] = useState<DateSearchConfig>(DEFAULT_DATE_SEARCH_CONFIG);
  const [minGuests, setMinGuests] = useState<number>(1);
  const [selectedCategory, setSelectedCategory] = useState<'All' | ListingCategory>('All');
  const [sortBy, setSortBy] = useState<SortOption>('recommended');
  const [filters, setFilters] = useState<ExploreFilterState>(DEFAULT_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Hidden developer DHT overlay inspection (default OFF, toggled only inside Account Developer accordion)
  const [drawIndexCells, setDrawIndexCells] = useState(false);
  const [fitBoundsVersion, setFitBoundsVersion] = useState(0);

  // Data state
  const [searchOutput, setSearchOutput] = useState<SearchOutput | null>(null);
  const [loadingSearch, setLoadingSearch] = useState(true);
  const [photosByHash, setPhotosByHash] = useState<Record<ActionHash, ListingPhoto[]>>({});
  const [reviewsByHash, setReviewsByHash] = useState<Record<ActionHash, ListingReviews>>({});
  const [hostVerifiedMap, setHostVerifiedMap] = useState<Record<string, string | null>>({});

  // Detail & User state
  const [tripTarget, setTripTarget] = useState<string>();
  const [myBookings, setMyBookings] = useState<BookingView[]>([]);
  const [myListings, setMyListings] = useState<ListingView[]>([]);
  const [incomingRequests, setIncomingRequests] = useState<BookingView[]>([]);
  const [busyRangesByHash, setBusyRangesByHash] = useState<Record<ActionHash, BusyRange[]>>({});
  const [bookingBusyByHash, setBookingBusyByHash] = useState<Record<ActionHash, BusyRange[]>>({});
  const [hostBlockedByHash, setHostBlockedByHash] = useState<Record<ActionHash, BusyRange[]>>({});
  const [allListingsLookup, setAllListingsLookup] = useState<Record<ActionHash, Listing>>({});
  const [allMatchesByHash, setAllMatchesByHash] = useState<Record<ActionHash, ListingMatch>>({});
  const [myIdentityLinks, setMyIdentityLinks] = useState<IdentityLink[]>([]);
  const [onboardingPrefs, setOnboardingPrefs] = useState<OnboardingPreferences>(() =>
    defaultOnboardingPreferences(),
  );
  const [onboardingProgress, setOnboardingProgress] = useState<OnboardingProgress>(() =>
    defaultOnboardingProgress(),
  );
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const onboardingOpenRef = useRef(false);
  onboardingOpenRef.current = onboardingOpen;

  // Interactive & dev states
  const [hoveredHash, setHoveredHash] = useState<ActionHash | null>(null);
  const [latencyMs, setLatencyMs] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Live P2P notifications & unread state (per-agent persisted in localStorage)
  // Private conversations: summaries only (no message text) for badges and the inbox.
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [conversationsLoaded, setConversationsLoaded] = useState(false);
  const [openConversation, setOpenConversation] = useState<OpenConversation | null>(null);
  /** When this page last completed a conversation sync with this node (null: not yet). */
  const [conversationsSyncedAt, setConversationsSyncedAt] = useState<number | null>(null);
  const [checkingMessages, setCheckingMessages] = useState(false);
  const [notifState, setNotifState] = useState<AgentNotificationState>(() =>
    emptyNotificationState(),
  );
  const notifStateRef = useRef<AgentNotificationState>(notifState);
  const notifBaselineSeededRef = useRef(false);
  /** Bookings already told about the current executor delay, by "viewer:request". */
  const delayNotifiedRef = useRef(new Set<string>());
  /** Incoming message hashes already announced by a toast (this session, this identity). */
  const announcedMessagesRef = useRef<Set<ActionHash>>(new Set());
  const pollInFlightGenRef = useRef<number | null>(null);
  // Every booking fetch takes a number; one that finishes after a newer fetch started is
  // dropped, so a slow background poll never overwrites what a fresh refresh just showed.
  const bookingsGenRef = useRef(0);
  const allListingsLookupRef = useRef<Record<ActionHash, Listing>>(allListingsLookup);

  useEffect(() => {
    notifStateRef.current = notifState;
  }, [notifState]);

  useEffect(() => {
    allListingsLookupRef.current = allListingsLookup;
  }, [allListingsLookup]);

  const updateNotifState = useCallback(
    (updater: (prev: AgentNotificationState) => AgentNotificationState) => {
      setNotifState((prev) => {
        const next = updater(prev);
        notifStateRef.current = next;
        if (adapter) {
          saveAgentNotificationState(adapter.myAgent, next);
        }
        return next;
      });
    },
    [adapter],
  );

  // Load persisted per-agent notification & onboarding state when adapter connects
  useEffect(() => {
    if (!adapter) return;
    const loaded = loadAgentNotificationState(adapter.myAgent);
    setNotifState(loaded);
    notifStateRef.current = loaded;
    notifBaselineSeededRef.current = false;
    // A new identity: drop everything decrypted for the previous one.
    announcedMessagesRef.current = new Set();
    clearConversationStore();
    setConversations([]);
    setConversationsLoaded(false);
    setOpenConversation(null);
    setConversationsSyncedAt(null);
    pollInFlightGenRef.current = null;

    const loadedOnboarding = loadOnboardingPreferences(adapter.myAgent);
    const loadedProgress = loadOnboardingProgress(adapter.myAgent);
    setOnboardingPrefs(loadedOnboarding);
    setOnboardingProgress((prev) => (onboardingOpenRef.current ? prev : loadedProgress));
    const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const hasScenarioParam = Boolean(
      searchParams && (searchParams.has('walletScenario') || searchParams.has('arrivalScenario')),
    );
    setOnboardingOpen((currentlyOpen) => {
      if (desktopBridge && (loadedOnboarding.completed || loadedOnboarding.skipped)) {
        return false;
      }
      return currentlyOpen || (!hasScenarioParam && shouldShowOnboarding(loadedOnboarding));
    });
  }, [adapter, adapterAgentVersion]);

  const handleDismissCancellation = useCallback(
    (requestHash: ActionHash) => {
      updateNotifState((prev) => ({
        ...prev,
        unseenHostCancellations: prev.unseenHostCancellations.filter((h) => h !== requestHash),
      }));
    },
    [updateNotifState],
  );

  const showToast = useCallback((text: string, isError = false) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, isError }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  // Connect live Holochain adapter when launched inside hc-spin / Holochain Launcher
  useEffect(() => {
    let active = true;
    setAdapterError(null);
    createHomesDemoAdapter()
      .then((resolved) => {
        if (!active) return;
        if (!inLauncherEnv && resolved instanceof MockHolochainAdapter && typeof window !== 'undefined') {
          const scenario = new URLSearchParams(window.location.search).get('arrivalScenario');
          if (
            scenario === 'guest-all-states' ||
            scenario === 'guest-correction' ||
            scenario === 'guest-offline-host' ||
            scenario === 'host-sharing-states'
          ) {
            applyMockArrivalScenario(resolved, scenario as MockArrivalScenarioId);
          }
          // Mock-only test hook for Playwright identity-switching & offline tests (never defined in live mode).
          (window as unknown as Record<string, unknown>).__HOMESDEMO_MOCK_TEST__ = {
            switchAgent: (agent: string) => {
              ++bookingsGenRef.current;
              setTripTarget(undefined);
              setCompareHashes([]);
              setCompareModalOpen(false);
              resolved.switchMockAgent(agent);
              setMyBookings([]);
              setMyListings([]);
              setIncomingRequests([]);
              // Drop everything decrypted for the previous identity before anything re-renders.
              clearConversationStore();
              setConversations([]);
              setOpenConversation(null);
              setSelectedListingHash(null);
              setDetailPreviewMode(false);
              setDetailReturnView(null);
              setAdapterAgentVersion((v) => v + 1);
            },
            setHostOffline: (offline: boolean) => {
              resolved.setMockHostOffline(offline);
            },
            setNextUpdateListingError: (message: string | null) => {
              resolved.setMockNextUpdateListingError(message);
            },
            applyScenario: (id: MockArrivalScenarioId) => {
              applyMockArrivalScenario(resolved, id);
              setAdapterAgentVersion((v) => v + 1);
            },
          };
        }
        setAdapter(resolved);
      })
      .catch((err) => {
        if (active) {
          const message =
            err instanceof Error ? err.message : 'Failed to initialize Holochain adapter';
          setAdapterError(message);
          showToast(message, true);
        }
      });
    return () => {
      active = false;
    };
  }, [showToast, adapterRetryCount, inLauncherEnv]);

  // Hosts: this conductor delivers private arrival details to confirmed guests. Catch up now,
  // then let the conductor's scheduler keep delivering every 15 minutes while the app runs
  // (docs/PRIVATE_ARRIVAL_INFORMATION.md). Guests and hosts without listings do nothing.
  useEffect(() => {
    if (!adapter?.deliverDueArrivalInfo) return;
    adapter
      .enableArrivalScheduler?.()
      .then(() => adapter.deliverDueArrivalInfo!())
      .catch((err) => console.warn('Arrival information delivery did not run:', sanitizePrivateError(err)));
  }, [adapter, adapterAgentVersion]);

  // Hydrate persisted currency & named trip lists from adapter
  useEffect(() => {
    if (!adapter) return;
    let active = true;
    Promise.all([adapter.getPreferredCurrency(), adapter.getSavedTripLists()])
      .then(([prefCurrency, tripLists]) => {
        if (!active) return;
        setCurrency(prefCurrency);
        setSavedTripLists(tripLists);
      })
      .catch((err) => {
        if (active) {
          showToast(err instanceof Error ? err.message : 'Failed to load preferences', true);
        }
      });
    return () => {
      active = false;
    };
  }, [adapter, adapterAgentVersion, showToast]);

  const savedHashes = useMemo(
    () => Array.from(new Set(savedTripLists.flatMap((l) => l.listingHashes))),
    [savedTripLists],
  );

  const handleChangeCurrency = useCallback(
    (next: CurrencyCode) => {
      setCurrency(next);
      if (adapter) void adapter.setPreferredCurrency(next);
    },
    [adapter],
  );

  const handleOpenSaveModal = useCallback((hash: ActionHash) => {
    setSaveModalListingHash(hash);
  }, []);

  const handleToggleInTripList = useCallback(
    async (listId: string, listingHash: ActionHash) => {
      if (!adapter) return;
      const target = savedTripLists.find((l) => l.id === listId);
      const wasIn = target?.listingHashes.includes(listingHash) ?? false;
      const updated = await adapter.toggleListingInTripList(listId, listingHash);
      setSavedTripLists(updated);
      if (target) {
        showToast(wasIn ? `Removed from "${target.name}".` : `Saved to "${target.name}".`);
      }
    },
    [adapter, savedTripLists, showToast],
  );

  const handleCreateTripList = useCallback(
    async (name: string, datesNote?: string) => {
      if (!adapter) return;
      await adapter.createSavedTripList(name, datesNote);
      const updated = await adapter.getSavedTripLists();
      setSavedTripLists(updated);
      showToast(`Created trip list "${name}".`);
    },
    [adapter, showToast],
  );

  const handleCreateListAndAdd = useCallback(
    async (name: string, datesNote: string | undefined, listingHash: ActionHash) => {
      if (!adapter) return;
      const created = await adapter.createSavedTripList(name, datesNote);
      const updated = await adapter.toggleListingInTripList(created.id, listingHash);
      setSavedTripLists(updated);
      showToast(`Saved stay to "${name}".`);
    },
    [adapter, showToast],
  );

  const handleRenameTripList = useCallback(
    async (listId: string, name: string, datesNote?: string) => {
      if (!adapter) return;
      const updated = await adapter.renameSavedTripList(listId, name, datesNote);
      setSavedTripLists(updated);
      showToast(`Renamed trip list to "${name}".`);
    },
    [adapter, showToast],
  );

  const handleDeleteTripList = useCallback(
    async (listId: string) => {
      if (!adapter) return;
      const target = savedTripLists.find((l) => l.id === listId);
      const updated = await adapter.deleteSavedTripList(listId);
      setSavedTripLists(updated);
      if (target) {
        showToast(`Deleted trip list "${target.name}".`);
      }
    },
    [adapter, savedTripLists, showToast],
  );

  const toggleCompare = useCallback(
    (hash: ActionHash) => {
      setCompareHashes((prev) => {
        if (prev.includes(hash)) {
          const next = prev.filter((item) => item !== hash);
          if (next.length === 0) setCompareModalOpen(false);
          return next;
        }
        if (prev.length >= 3) {
          showToast('You can compare up to 3 stays at once.', true);
          return prev;
        }
        return [...prev, hash];
      });
    },
    [showToast],
  );

  // Strict exact-date filtering only when mode === 'exact' and flexDays === 0;
  // flexible mode & ± days scan busy_ranges locally so earliest open windows surface cleanly.
  const exactFilterCheckInUs =
    dateConfig.mode === 'exact' && dateConfig.flexDays === 0 ? dateConfig.checkInUs : null;
  const exactFilterCheckOutUs =
    dateConfig.mode === 'exact' && dateConfig.flexDays === 0 ? dateConfig.checkOutUs : null;

  // Refresh Explore search results (defaults to H3 silently; switches to Both only when dev DHT inspector is ON)
  const runSearch = useCallback(async () => {
    if (!adapter) return;
    setLoadingSearch(true);
    try {
      const output = await adapter.searchListings({
        center,
        radius_km: effectivePublicSearchRadiusKm(radiusKm),
        method: drawIndexCells ? 'Both' : 'H3',
        min_guests: minGuests > 1 ? minGuests : null,
        max_guests: null,
        available_check_in: exactFilterCheckInUs,
        available_check_out: exactFilterCheckOutUs,
      });
      setSearchOutput(output);

      const photoEntries: Record<ActionHash, ListingPhoto[]> = {};
      const reviewEntries: Record<ActionHash, ListingReviews> = {};
      const hostChecks: Record<string, string | null> = {};

      await Promise.all(
        output.matches.map(async (match) => {
          const [photos, reviews, links] = await Promise.all([
            adapter.getListingPhotos(match.listing_hash),
            adapter.getReviewsForListing(match.listing_hash),
            adapter.getIdentityLinks(match.record.signed_action.hashed.content.author),
          ]);
          photoEntries[match.listing_hash] = photos;
          reviewEntries[match.listing_hash] = reviews;
          hostChecks[match.record.signed_action.hashed.content.author] =
            links[0]?.linked_agent ?? null;
        }),
      );

      setPhotosByHash((prev) => ({ ...prev, ...photoEntries }));
      setReviewsByHash((prev) => ({ ...prev, ...reviewEntries }));
      setHostVerifiedMap((prev) => ({ ...prev, ...hostChecks }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Search failed', true);
    } finally {
      setLoadingSearch(false);
    }
  }, [
    adapter,
    center,
    radiusKm,
    drawIndexCells,
    minGuests,
    exactFilterCheckInUs,
    exactFilterCheckOutUs,
    showToast,
  ]);

  // Refresh user trips, hosted listings, incoming requests, and Flowsta identity
  const refreshUserState = useCallback(async () => {
    if (!adapter) return;
    const gen = ++bookingsGenRef.current;
    try {
      const [trips, hosted, myLinks] = await Promise.all([
        adapter.getMyBookings(),
        adapter.getMyListings(),
        adapter.getIdentityLinks(adapter.myAgent),
      ]);

      if (gen === bookingsGenRef.current) setMyBookings(trips);
      setMyListings(hosted);
      setMyIdentityLinks(myLinks);

      const hostedByHash = new Map<ActionHash, ListingView>();
      const lookup: Record<ActionHash, Listing> = {};
      const matchLookup: Record<ActionHash, ListingMatch> = {};
      for (const item of hosted) {
        hostedByHash.set(item.listing_hash, item);
        lookup[item.listing_hash] = item.listing;
      }

      const relevantHashes = new Set<ActionHash>([
        ...hosted.map((h) => h.listing_hash),
        ...trips.map((t) => t.request.listing_hash),
        ...savedHashes,
        ...compareHashes,
      ]);

      const nextPhotos: Record<ActionHash, ListingPhoto[]> = {};
      const nextBusy: Record<ActionHash, BusyRange[]> = {};
      const nextBookingBusy: Record<ActionHash, BusyRange[]> = {};
      const nextHostBlocked: Record<ActionHash, BusyRange[]> = {};
      const nextReviews: Record<ActionHash, ListingReviews> = {};
      const nextHostVerified: Record<string, string | null> = {};
      const hostReqs: BookingView[] = [];

      await Promise.all(
        Array.from(relevantHashes).map(async (hash) => {
          const hostedView = hostedByHash.get(hash);
          const [listingRecord, photos, busy, bookingBusy, hostBlocked, reviews] = await Promise.all([
            hostedView ? Promise.resolve(hostedView.record) : adapter.getListing(hash),
            adapter.getListingPhotos(hash),
            adapter.getBusyRangesForListing(hash),
            adapter.getBookingBusyRangesForListing(hash),
            adapter.getHostBlockedRanges(hash),
            adapter.getReviewsForListing(hash),
          ]);
          nextPhotos[hash] = photos;
          nextBusy[hash] = busy;
          nextBookingBusy[hash] = bookingBusy;
          nextHostBlocked[hash] = hostBlocked;
          nextReviews[hash] = reviews;

          const listingEntry = hostedView?.listing ?? listingRecord?.entry.Present;
          if (listingRecord && listingEntry) {
            lookup[hash] = listingEntry;
            matchLookup[hash] = {
              listing_hash: hash,
              record: listingRecord,
              listing: listingEntry,
              haversine_km: 0,
              euclidean_km: 0,
              rating: {
                review_count: reviews.summary.review_count,
                average_rating: reviews.summary.average_rating,
              },
              busy_ranges: busy,
            };
            const author = listingRecord.signed_action.hashed.content.author;
            const links = await adapter.getIdentityLinks(author);
            nextHostVerified[author] = links[0]?.linked_agent ?? null;
          }
        }),
      );

      setAllListingsLookup((prev) => ({ ...prev, ...lookup }));
      setAllMatchesByHash((prev) => ({ ...prev, ...matchLookup }));

      await Promise.all(
        hosted.map(async (h) => {
          const reqs = await adapter.getBookingRequestsForListing(h.listing_hash);
          for (const r of reqs) {
            if (!r.request_hash.startsWith('uhCkkBusyReq_')) {
              hostReqs.push(r);
            }
          }
        }),
      );

      hostReqs.sort(
        (a, b) =>
          b.request_record.signed_action.hashed.content.timestamp -
          a.request_record.signed_action.hashed.content.timestamp,
      );

      setPhotosByHash((prev) => ({ ...prev, ...nextPhotos }));
      setBusyRangesByHash((prev) => ({ ...prev, ...nextBusy }));
      setBookingBusyByHash((prev) => ({ ...prev, ...nextBookingBusy }));
      setHostBlockedByHash((prev) => ({ ...prev, ...nextHostBlocked }));
      setReviewsByHash((prev) => ({ ...prev, ...nextReviews }));
      setHostVerifiedMap((prev) => ({ ...prev, ...nextHostVerified }));
      if (gen === bookingsGenRef.current) setIncomingRequests(hostReqs);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load account data', true);
    }
  }, [adapter, savedHashes, compareHashes, showToast]);

  useEffect(() => {
    runSearch();
  }, [runSearch, adapterAgentVersion]);

  useEffect(() => {
    refreshUserState();
  }, [refreshUserState, adapterAgentVersion]);

  const refreshAll = useCallback(async () => {
    await Promise.all([runSearch(), refreshUserState()]);
    notifyWalletMutation('bookings-updated');
  }, [runSearch, refreshUserState]);

  /** Syncs incoming private messages (receipts them) and refreshes the conversation list. */
  const refreshConversations = useCallback(
    async (hostedRequests: ReadonlySet<ActionHash>, announce: boolean) => {
      if (!adapter) return;
      try {
        const outcome = await adapter.syncPrivateMessages().catch(() => null);
        const list = await adapter.getPrivateConversations();
        setConversations(list);
        setConversationsError(null);
        // Only a sync that ran counts as "checked": listing what this node already holds does not.
        if (outcome) setConversationsSyncedAt(Date.now());
        if (outcome) {
          const toasts = noticeToasts(outcome.new_messages, announcedMessagesRef.current, adapter.myAgent, hostedRequests);
          if (announce) for (const t of toasts) showToast(t);
        }
      } catch (err) {
        setConversationsError(err instanceof Error ? err.message : String(err));
      } finally {
        setConversationsLoaded(true);
      }
    },
    [adapter, showToast],
  );

  const incomingRequestsRef = useRef<BookingView[]>([]);
  const hostedRequestSet = () => new Set(incomingRequestsRef.current.map((r) => r.request_hash));

  const openBookingConversation = useCallback(
    (booking: BookingView) => {
      const asGuest = booking.request_record.signed_action.hashed.content.author === adapter?.myAgent;
      setOpenConversation({
        target: { type: 'Booking', request_hash: booking.request_hash },
        title: allListingsLookupRef.current[booking.request.listing_hash]?.title ?? 'Your stay',
        heading: asGuest ? 'Messages with your host' : 'Messages with your guest',
      });
    },
    [adapter],
  );

  const openSummaryConversation = useCallback(
    (summary: ConversationSummary) => {
      const listingHash =
        summary.listing_hash ?? (summary.context.type === 'Enquiry' ? summary.context.listing_hash : null);
      setOpenConversation({
        target: targetOf(summary.context),
        title: (listingHash && allListingsLookupRef.current[listingHash]?.title) || 'A listing',
        heading: summary.my_role === 'Host' ? 'Messages with your guest' : 'Messages with your host',
      });
    },
    [],
  );

  // Lightweight 5s background poll when tab is visible: refreshes trips, incoming requests,
  // and P2P messages, firing toasts on newly arrived messages & booking status transitions.
  const pollLiveActivity = useCallback(async () => {
    if (!adapter || pollInFlightGenRef.current !== null) return;
    const gen = ++bookingsGenRef.current;
    pollInFlightGenRef.current = gen;
    try {
      const [trips, hosted] = await Promise.all([adapter.getMyBookings(), adapter.getMyListings()]);
      if (adapter.agreements && hosted.length > 0) {
        void adapter.agreements.process_host_duties(null).catch(() => undefined);
      }

      const hostReqs: BookingView[] = [];
      await Promise.all(
        hosted.map(async (h) => {
          const reqs = await adapter.getBookingRequestsForListing(h.listing_hash);
          for (const r of reqs) {
            if (!r.request_hash.startsWith('uhCkkBusyReq_')) {
              hostReqs.push(r);
            }
          }
        }),
      );
      hostReqs.sort(
        (a, b) =>
          b.request_record.signed_action.hashed.content.timestamp -
          a.request_record.signed_action.hashed.content.timestamp,
      );

      // A refresh started while this poll was in flight: its answer is newer, keep it.
      if (gen !== bookingsGenRef.current) return;
      setMyBookings(trips);
      setMyListings(hosted);
      setIncomingRequests(hostReqs);
      incomingRequestsRef.current = hostReqs;

      const lookup: Record<ActionHash, Listing> = { ...allListingsLookupRef.current };
      for (const h of hosted) {
        lookup[h.listing_hash] = h.listing;
      }

      const isPostBoot = notifBaselineSeededRef.current;
      // Generic, content-free notices; messages that arrived while the app was closed are
      // counted as unread but not toasted.
      await refreshConversations(new Set(hostReqs.map((r) => r.request_hash)), isPostBoot);

      if (gen !== bookingsGenRef.current) return;
      const prevNotif = notifStateRef.current;
      const hostDiff = detectBookingStatusTransitions(prevNotif.hostBookingStatuses, hostReqs);
      const guestDiff = detectBookingStatusTransitions(prevNotif.guestBookingStatuses, trips);

      // A partial DHT result can temporarily omit a known confirmed stay.
      // Keep its last status so a later cancellation remains a transition.
      for (const [hash, status] of Object.entries(prevNotif.hostBookingStatuses)) {
        if (status !== 'Requested') hostDiff.nextStatuses[hash] ??= status;
      }
      const nextUnseenHostCancels = new Set(prevNotif.unseenHostCancellations);
      const nextUnseenGuestUpdates = new Set(prevNotif.unseenGuestUpdates);

      for (const tr of hostDiff.transitions) {
        const lc = lifecycleOf(tr.booking);
        const title = lookup[tr.booking.request.listing_hash]?.title ?? 'your listing';
        const dates = formatRangeShort(tr.booking.request.check_in, tr.booking.request.check_out);
        if (tr.from === null && tr.to !== 'Requested') continue; // first sight: nothing changed
        if (tr.to === 'Cancelled' || tr.to === 'CancellationPending') {
          nextUnseenHostCancels.add(tr.booking.request_hash);
        }
        const message = transitionMessage(tr.from, lc, 'host', title, dates);
        if (isPostBoot && message) showToast(message);
      }

      if (isPostBoot && hostDiff.withdrawnPendingHashes.length > 0) {
        showToast('A pending booking request was withdrawn.');
      }

      for (const tr of guestDiff.transitions) {
        if (tr.from === null) continue;
        const lc = lifecycleOf(tr.booking);
        const title = lookup[tr.booking.request.listing_hash]?.title ?? 'your stay';
        const dates = formatRangeShort(tr.booking.request.check_in, tr.booking.request.check_out);
        // Refund wording only ever comes from a recorded escrow outcome (see transitionMessage).
        const message = transitionMessage(tr.from, lc, 'guest', title, dates);
        if (message) {
          nextUnseenGuestUpdates.add(tr.booking.request_hash);
          if (isPostBoot) showToast(message);
        }
      }

      // One notice per delay episode: an executor delay is an observation, so it is said once
      // (and again only if the booking is delayed afresh), never as a claim that money moved.
      for (const [list, viewer] of [[hostReqs, 'host'], [trips, 'guest']] as const) {
        for (const b of list) {
          const lc = lifecycleOf(b);
          const key = `${viewer}:${b.request_hash}`;
          if (!lc.executor_delayed) {
            delayNotifiedRef.current.delete(key);
            continue;
          }
          if (delayNotifiedRef.current.has(key)) continue;
          delayNotifiedRef.current.add(key);
          const title = lookup[b.request.listing_hash]?.title ?? (viewer === 'guest' ? 'your stay' : 'your listing');
          const message = executorDelayMessage(lc, viewer, title, formatRangeShort(b.request.check_in, b.request.check_out));
          if (isPostBoot && message) showToast(message);
        }
      }

      notifBaselineSeededRef.current = true;

      updateNotifState((prev) => ({
        ...prev,
        hostBookingStatuses: hostDiff.nextStatuses,
        guestBookingStatuses: guestDiff.nextStatuses,
        unseenHostCancellations: Array.from(nextUnseenHostCancels),
        unseenGuestUpdates: Array.from(nextUnseenGuestUpdates),
      }));
    } catch {
      // Silent on transient background poll errors
    } finally {
      if (pollInFlightGenRef.current === gen) pollInFlightGenRef.current = null;
    }
  }, [adapter, showToast, updateNotifState, refreshConversations]);

  useEffect(() => {
    if (activeView === 'messages' && adapter && !conversationsLoaded) {
      void refreshConversations(hostedRequestSet(), false);
    }
  }, [activeView, adapter, conversationsLoaded, refreshConversations]);

  useEffect(() => {
    if (!adapter) return;
    void pollLiveActivity();

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollLiveActivity();
      }
    }, 5000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pollLiveActivity();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    // Back online, or the network interface changed (Wi-Fi to mobile, a VPN): reconcile now
    // rather than at the next tick. pollLiveActivity is single-flight, so a burst of events
    // never stacks refreshes; the conductor re-establishes its own peer connections.
    const handleNetworkChange = () => {
      if (document.visibilityState === 'visible') void pollLiveActivity();
    };
    let scheduled: number | undefined;
    const unsubscribe = adapter.onActivityHint?.(() => {
      if (scheduled !== undefined) return;
      scheduled = window.setTimeout(() => {
        scheduled = undefined;
        handleNetworkChange();
      }, 400);
    });
    window.addEventListener('online', handleNetworkChange);
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    connection?.addEventListener?.('change', handleNetworkChange);

    return () => {
      unsubscribe?.();
      window.clearTimeout(scheduled);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleNetworkChange);
      connection?.removeEventListener?.('change', handleNetworkChange);
    };
  }, [adapter, pollLiveActivity]);

  const unreadMessagesByThread = useMemo(() => unreadByBooking(conversations), [conversations]);
  const messagesUnreadCount = useMemo(() => totalUnread(conversations), [conversations]);

  const unseenCancelledSet = useMemo(
    () => new Set(notifState.unseenHostCancellations),
    [notifState.unseenHostCancellations],
  );

  const attention = hostAttention(incomingRequests, unseenCancelledSet);
  useEffect(() => {
    if (activeView !== 'trips') setTripTarget(undefined);
  }, [activeView]);

  const tripsUnreadCount = useMemo(() => {
    const unreadGuestMsgs = myBookings.reduce(
      (sum, b) => sum + (unreadMessagesByThread[b.request_hash] ?? 0),
      0,
    );
    return unreadGuestMsgs + notifState.unseenGuestUpdates.length;
  }, [myBookings, unreadMessagesByThread, notifState.unseenGuestUpdates.length]);

  // Flexible / ± days local window scan per listing
  const isFlexibleScanActive =
    dateConfig.mode === 'flexible' ||
    (dateConfig.mode === 'exact' &&
      dateConfig.flexDays > 0 &&
      dateConfig.checkInUs !== null &&
      dateConfig.checkOutUs !== null);

  const matchedWindowByHash = useMemo<Record<ActionHash, OpenWindowMatch | null>>(() => {
    if (!isFlexibleScanActive) return {};
    const out: Record<ActionHash, OpenWindowMatch | null> = {};
    for (const m of searchOutput?.matches ?? []) {
      out[m.listing_hash] = findEarliestOpenWindow(m.busy_ranges, dateConfig);
    }
    return out;
  }, [isFlexibleScanActive, searchOutput, dateConfig]);

  const displayNights = useMemo(() => {
    if (dateConfig.mode === 'flexible') {
      return dateConfig.flexLength === 'weekend'
        ? 3
        : dateConfig.flexLength === 'week'
          ? 7
          : 28;
    }
    if (dateConfig.checkInUs && dateConfig.checkOutUs) {
      return Math.max(1, countNights(dateConfig.checkInUs, dateConfig.checkOutUs));
    }
    return 3;
  }, [dateConfig]);

  const matchesClientFilters = useCallback(
    (match: ListingMatch, filterState: ExploreFilterState): boolean => {
      if (match.listing.status !== 'Active') return false;
      const extras = match.listing.extras;
      // The price filter is in GBP; listings may be priced in other currencies.
      const nightly = toGbp(extras?.nightly_price ?? 110, extras?.price_currency ?? 'GBP');
      if (nightly < filterState.minPriceGbp || nightly > filterState.maxPriceGbp) return false;
      if (filterState.minBedrooms !== null && (extras?.bedrooms ?? 0) < filterState.minBedrooms) {
        return false;
      }
      if (selectedCategory !== 'All' && extras?.category !== selectedCategory) return false;
      if (filterState.amenities.length > 0) {
        const listAmenities = extras?.amenities ?? [];
        if (!filterState.amenities.every((a) => listAmenities.includes(a))) return false;
      }
      if (filterState.verifiedHostsOnly) {
        const author = match.record.signed_action.hashed.content.author;
        if (!hostVerifiedMap[author]) return false;
      }
      if (filterState.acceptsHoloFuelOnly && !extras?.accepts_holofuel) {
        return false;
      }
      if (isFlexibleScanActive && !matchedWindowByHash[match.listing_hash]) {
        return false;
      }
      return true;
    },
    [selectedCategory, hostVerifiedMap, isFlexibleScanActive, matchedWindowByHash],
  );

  // Client-side v2 UI extension filters + flexible window availability + immediate Sort By
  const filteredMatches = useMemo<ListingMatch[]>(() => {
    const raw = searchOutput?.matches ?? [];
    const filtered = raw.filter((match) => matchesClientFilters(match, filters));

    return sortMatches(filtered, sortBy, {
      reviewsByHash,
      hostVerifiedMap,
      checkInUs: exactFilterCheckInUs,
      checkOutUs: exactFilterCheckOutUs,
      fallbackNights: displayNights,
      matchedWindowByHash,
    });
  }, [
    searchOutput,
    filters,
    matchesClientFilters,
    sortBy,
    reviewsByHash,
    hostVerifiedMap,
    exactFilterCheckInUs,
    exactFilterCheckOutUs,
    displayNights,
    matchedWindowByHash,
  ]);

  const getDraftFilterMatchCount = useCallback(
    (draft: ExploreFilterState) =>
      (searchOutput?.matches ?? []).filter((m) => matchesClientFilters(m, draft)).length,
    [searchOutput, matchesClientFilters],
  );

  const mergedMatchesByHash = useMemo<Record<ActionHash, ListingMatch>>(() => {
    const map: Record<ActionHash, ListingMatch> = { ...allMatchesByHash };
    for (const m of searchOutput?.matches ?? []) {
      map[m.listing_hash] = m;
    }
    return map;
  }, [allMatchesByHash, searchOutput]);

  const compareItems = useMemo<ListingMatch[]>(() => {
    return compareHashes
      .map((hash) => mergedMatchesByHash[hash])
      .filter((item): item is ListingMatch => Boolean(item));
  }, [compareHashes, mergedMatchesByHash]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.minPriceGbp > 0 || filters.maxPriceGbp < 400) count++;
    if (filters.minBedrooms !== null) count++;
    if (filters.amenities.length > 0) count += filters.amenities.length;
    if (filters.verifiedHostsOnly) count++;
    if (filters.acceptsHoloFuelOnly) count++;
    return count;
  }, [filters]);

  // Resolve selected listing detail even if outside current Explore radius
  const [externalDetailMatch, setExternalDetailMatch] = useState<ListingMatch | null>(null);

  const loadAndOpenListing = useCallback(
    async (
      hash: ActionHash,
      opts: { previewMode: boolean; returnView: AppView; prefillWindow?: OpenWindowMatch | null },
    ) => {
      setSelectedListingHash(hash);
      setDetailPrefillWindow(opts.prefillWindow ?? null);
      setDetailPreviewMode(opts.previewMode);
      setDetailReturnView(opts.returnView);
      setMobileMapOpen(false);
      setActiveView('explore');

      const inCurrent = searchOutput?.matches.find((m) => m.listing_hash === hash);
      if (!inCurrent && adapter) {
        const hostedItem = myListings.find((l) => l.listing_hash === hash);
        const rec = hostedItem?.record ?? (await adapter.getListing(hash));
        if (rec?.entry.Present) {
          const [photos, reviews, busy, links] = await Promise.all([
            adapter.getListingPhotos(hash),
            adapter.getReviewsForListing(hash),
            adapter.getBusyRangesForListing(hash),
            adapter.getIdentityLinks(rec.signed_action.hashed.content.author),
          ]);
          setPhotosByHash((prev) => ({ ...prev, [hash]: photos }));
          setReviewsByHash((prev) => ({ ...prev, [hash]: reviews }));
          setBusyRangesByHash((prev) => ({ ...prev, [hash]: busy }));
          setHostVerifiedMap((prev) => ({
            ...prev,
            [rec.signed_action.hashed.content.author]: links[0]?.linked_agent ?? null,
          }));
          setExternalDetailMatch({
            listing_hash: hash,
            record: rec,
            listing: rec.entry.Present,
            haversine_km: 0,
            euclidean_km: 0,
            rating: {
              review_count: reviews.summary.review_count,
              average_rating: reviews.summary.average_rating,
            },
            busy_ranges: busy,
          });
        }
      } else {
        setExternalDetailMatch(null);
      }
    },
    [adapter, searchOutput, myListings],
  );

  // The phone's back button walks back through the app; an open sheet closes first.
  const { goBack } = useAppHistory<AppPlace>(
    {
      view: activeView,
      map: mobileMapOpen,
      listing: selectedListingHash,
      preview: detailPreviewMode,
      returnView: detailReturnView,
    },
    (place) => {
      if (place.listing) {
        void loadAndOpenListing(place.listing, {
          previewMode: place.preview,
          returnView: place.returnView ?? 'explore',
        });
        return;
      }
      setSelectedListingHash(null);
      setDetailPrefillWindow(null);
      setDetailPreviewMode(false);
      setDetailReturnView(null);
      setMobileMapOpen(place.map);
      setActiveView(place.view);
    },
    () => {
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open]');
      if (dialogs.length === 0) return false;
      if (filtersOpen) setFiltersOpen(false);
      else if (saveModalListingHash) setSaveModalListingHash(null);
      else if (compareModalOpen) setCompareModalOpen(false);
      else if (openConversation) setOpenConversation(null);
      else {
        const top = dialogs[dialogs.length - 1];
        const close = top.querySelector<HTMLButtonElement>('button[aria-label^="Close"]');
        if (close) close.click();
        else top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
      return true;
    },
  );

  // Every screen opens at its top, and the results list is where the guest left it.
  const exploreScroll = useRef(0);
  const screenKey = `${activeView}:${selectedListingHash ?? ''}`;
  const onResults = screenKey === 'explore:';
  // A layout effect, so it stops listening before the next screen's scroll to the top.
  useLayoutEffect(() => {
    if (!onResults) return;
    const remember = () => {
      exploreScroll.current = window.scrollY;
    };
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, [onResults]);
  useLayoutEffect(() => {
    window.scrollTo(0, onResults ? exploreScroll.current : 0);
  }, [screenKey, onResults]);

  const openListingDetail = useCallback(
    (hash: ActionHash, prefillWindow?: OpenWindowMatch | null) => {
      const returnView: AppView =
        activeView === 'saved' || activeView === 'trips' || activeView === 'host'
          ? activeView
          : 'explore';
      return loadAndOpenListing(hash, {
        previewMode: false,
        returnView,
        prefillWindow,
      });
    },
    [activeView, loadAndOpenListing],
  );

  const openListingPreview = useCallback(
    (hash: ActionHash) => {
      return loadAndOpenListing(hash, {
        previewMode: true,
        returnView: 'host',
      });
    },
    [loadAndOpenListing],
  );

  const selectedDetailMatch = useMemo(() => {
    if (!selectedListingHash) return null;
    return (
      searchOutput?.matches.find((m) => m.listing_hash === selectedListingHash) ??
      externalDetailMatch ??
      allMatchesByHash[selectedListingHash] ??
      null
    );
  }, [selectedListingHash, searchOutput, externalDetailMatch, allMatchesByHash]);

  const reviewedBookingHashes = useMemo(() => {
    const set = new Set<ActionHash>();
    Object.values(reviewsByHash).forEach((lr) => {
      lr.reviews.forEach((r) => set.add(r.review.booking_request_hash));
    });
    return set;
  }, [reviewsByHash]);

  const handleSelectDestination = (place: Place) => {
    setDestinationLabel(place.label);
    // Mark the search as loading now, so the map waits for the new matches before it fits to them.
    if (place.lat !== center.lat || place.lng !== center.lng) setLoadingSearch(true);
    setCenter({ lat: place.lat, lng: place.lng });
    setSelectedListingHash(null);
    setFitBoundsVersion((v) => v + 1);
  };

  const handleChangeRadius = useCallback((nextRadius: number) => {
    setRadiusKm(nextRadius);
    setFitBoundsVersion((v) => v + 1);
  }, []);

  const handleSelectCategory = useCallback((cat: 'All' | ListingCategory) => {
    setSelectedCategory(cat);
    setFitBoundsVersion((v) => v + 1);
  }, []);

  const handleSearchArea = useCallback((nextCenter: GeoPoint, nextRadiusKm: number) => {
    setCenter(nextCenter);
    setRadiusKm(nextRadiusKm);
    setDestinationLabel(`Map area (${nextCenter.lat.toFixed(2)}, ${nextCenter.lng.toFixed(2)})`);
    void reverseGeocode(nextCenter.lat, nextCenter.lng).then((resolved) => {
      if (resolved) setDestinationLabel(resolved);
    });
  }, []);

  const handleDropCenterPin = useCallback((point: GeoPoint) => {
    setCenter(point);
    setDestinationLabel(`Pinned (${point.lat.toFixed(3)}, ${point.lng.toFixed(3)})`);
    void reverseGeocode(point.lat, point.lng).then((resolved) => {
      if (resolved) setDestinationLabel(resolved);
    });
  }, []);

  const wallet = useWallet({
    agentKey: adapter?.myAgent ?? '',
    guestBookings: myBookings,
    hostBookings: incomingRequests,
    listingsByHash: allListingsLookup,
    photosByHash,
    active: activeView === 'wallet',
    onRefreshBookings: refreshUserState,
  });

  const walletConnection = useWalletConnection({
    walletSnapshot: wallet.snapshot,
    adapterError,
    isStale: wallet.isStale,
    onboardingInterrupted: onboardingProgress.interrupted,
    flowstaVerified: myIdentityLinks.length > 0,
    onSessionActivated: async () => {
      // Clear all identity-scoped state including Alpha 1.1 private messaging & arrival caches.
      announcedMessagesRef.current = new Set();
      clearConversationStore();
      setConversations([]);
      setConversationsLoaded(false);
      setOpenConversation(null);
      setConversationsSyncedAt(null);
      setSavedTripLists([]);
      setCompareHashes([]);
      setAllListingsLookup({});
      setAllMatchesByHash({});
      setMyBookings([]);
      setMyListings([]);
      setIncomingRequests([]);
      setPhotosByHash({});
      setReviewsByHash({});
      setToasts([]);
      setAdapterRetryCount((c) => c + 1);
      await wallet.refresh({ forceReconnect: true, syncBookings: true });
    },
  });

  // Subscribe to Electron desktop shell lifecycle and menu events when running packaged.
  useEffect(() => {
    if (!desktopBridge) return;
    let active = true;
    void desktopBridge.getLifecycle().then((snap) => {
      if (active) setDesktopLifecycle(snap);
    });
    void desktopBridge.getInfo().then((info) => {
      if (active) setDesktopInfo(info);
    });
    const offLifecycle = desktopBridge.onLifecycleChange((snap) => {
      if (!active) return;
      setDesktopLifecycle(snap);
      if (snap.phase === 'ready') {
        void walletConnection.detect();
        void desktopBridge.getInfo().then((info) => {
          if (active) setDesktopInfo(info);
        });
      }
    });
    const offMenu = desktopBridge.onMenuAction((action) => {
      if (action === 'open-settings') {
        setSelectedListingHash(null);
        setActiveView('account');
      } else if (action === 'open-diagnostics') {
        setSelectedListingHash(null);
        setActiveView('wallet');
      } else if (action === 'open-about') {
        setAboutModalOpen(true);
      } else if (action === 'import-invite') {
        setOnboardingProgress((prev) => ({
          ...prev,
          currentStep: 3,
          interrupted: true,
          updatedAt: Date.now(),
        }));
        setOnboardingOpen(true);
      }
    });
    return () => {
      active = false;
      offLifecycle();
      offMenu();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktopBridge]);

  // If a returning desktop participant already has a connected live wallet on initial load
  // (e.g. if a fallback port changed origin), don't re-open Step 1 of the onboarding wizard.
  // Never dismiss while a new participant is actively on Steps 2–6.
  const returningWalletDismissedRef = useRef(false);
  useEffect(() => {
    if (!desktopBridge || returningWalletDismissedRef.current) return;
    if (
      walletConnection.connection.state === 'Connected' &&
      walletConnection.connection.agentPubKey &&
      onboardingProgress.currentStep === 1 &&
      !onboardingProgress.interrupted
    ) {
      returningWalletDismissedRef.current = true;
      setOnboardingOpen(false);
    }
  }, [
    desktopBridge,
    walletConnection.connection.state,
    walletConnection.connection.agentPubKey,
    onboardingProgress.currentStep,
    onboardingProgress.interrupted,
  ]);

  const handleOpenBookingFromWallet = useCallback((role: 'guest' | 'host', bookingHash: string) => {
    if (role === 'guest') setTripTarget(bookingHash);
    setSelectedListingHash(null);
    setActiveView(role === 'host' ? 'host' : 'trips');
  }, []);

  const handleChangeExperience = useCallback(
    (experience: ExperiencePreference) => {
      if (!adapter) return;
      const next = saveOnboardingPreferences(adapter.myAgent, {
        ...onboardingPrefs,
        experience,
      });
      setOnboardingPrefs(next);
      showToast('Navigation preference updated.');
    },
    [adapter, onboardingPrefs, showToast],
  );

  const handleOnboardingStepChange = useCallback(
    (step: OnboardingStepNumber) => {
      const next = saveOnboardingProgress(adapter?.myAgent ?? '', {
        version: 1,
        currentStep: step,
        interrupted: step > 1 && step < 6,
        updatedAt: Date.now(),
      });
      setOnboardingProgress(next);
    },
    [adapter],
  );

  const handleReopenOnboarding = useCallback(
    (startStep?: OnboardingStepNumber) => {
      if (startStep) {
        const next = saveOnboardingProgress(adapter?.myAgent ?? '', {
          version: 1,
          currentStep: startStep,
          interrupted: startStep > 1 && startStep < 6,
          updatedAt: Date.now(),
        });
        setOnboardingProgress(next);
      }
      setOnboardingOpen(true);
    },
    [adapter],
  );

  const handleCompleteOnboarding = useCallback(
    (experience: ExperiencePreference, nextAction: 'explore' | 'host' | 'wallet') => {
      if (adapter) {
        const next = saveOnboardingPreferences(adapter.myAgent, {
          version: 1,
          completed: true,
          skipped: false,
          experience,
          completedAt: Date.now(),
        });
        setOnboardingPrefs(next);
        setOnboardingProgress(clearOnboardingProgress(adapter.myAgent));
      }
      setOnboardingOpen(false);
      setSelectedListingHash(null);
      setActiveView(nextAction);
    },
    [adapter],
  );

  const handleSkipOnboarding = useCallback(
    (currentStep: OnboardingStepNumber) => {
      if (adapter) {
        const next = saveOnboardingPreferences(adapter.myAgent, {
          ...onboardingPrefs,
          skipped: true,
        });
        setOnboardingPrefs(next);
        if (currentStep > 1 && currentStep < 6) {
          setOnboardingProgress(
            saveOnboardingProgress(adapter.myAgent, {
              version: 1,
              currentStep,
              interrupted: true,
              updatedAt: Date.now(),
            }),
          );
        }
      }
      setOnboardingOpen(false);
    },
    [adapter, onboardingPrefs],
  );

  const pendingHostCount = incomingRequests.filter((r) => lifecycleOf(r).status === 'Requested').length;
  const upcomingTripsCount = myBookings.filter((b) => {
    const group = tripGroup(lifecycleOf(b));
    return group === 'Upcoming' || group === 'Requests';
  }).length;
  const showCompareBar =
    compareItems.length > 0 &&
    (activeView === 'explore' || activeView === 'saved') &&
    !selectedDetailMatch;

  const saveModalTitle = saveModalListingHash
    ? mergedMatchesByHash[saveModalListingHash]?.listing.title ??
      allListingsLookup[saveModalListingHash]?.title ??
      'Selected Stay'
    : '';

  const desktopBlocked =
    desktopBridge !== null &&
    (!desktopLifecycle ||
      (desktopLifecycle.phase !== 'ready' &&
        !(desktopLifecycle.phase === 'degraded' && allowDegradedDesktop)));

  if (desktopBlocked) {
    const waitingSnap: DesktopLifecycleSnapshot = desktopLifecycle ?? {
      phase: 'starting_app',
      message: 'Starting HomesDemo…',
      error: null,
      dependencyProgress: null,
      dependencyStatus: null,
      credentials: {
        state: 'unavailable',
        backend: 'unknown',
        backendLabel: 'Checking…',
        osKeyringAvailable: false,
        hasStoredPassphrase: false,
        hasExistingKeystore: false,
        reason: null,
        backupSupported: false,
        recoveryNotice: '',
      },
      runtimeVersion: null,
      runtimeSource: null,
      mediaStatusLabel: 'Checking…',
      stages: DESKTOP_STARTUP_STAGES.map((st, i) => ({ ...st, status: i === 0 ? 'active' : 'pending' })),
      canRetry: false,
      canRestartService: false,
      updatedAt: Date.now(),
    };
    return (
      <DesktopStartupScreen
        lifecycle={waitingSnap}
        onRetry={async () => {
          const snap = await desktopBridge.retryStartup();
          setDesktopLifecycle(snap);
        }}
        onUnlockManual={async (passphrase) => {
          const snap = await desktopBridge.unlockManualPassphrase(passphrase);
          setDesktopLifecycle(snap);
        }}
        onRestartService={async () => {
          const snap = await desktopBridge.restartLocalService();
          setDesktopLifecycle(snap);
        }}
        onOpenDiagnostics={
          desktopLifecycle?.phase === 'degraded'
            ? () => {
                setAllowDegradedDesktop(true);
                setActiveView('wallet');
              }
            : undefined
        }
        onContinueDegraded={() => setAllowDegradedDesktop(true)}
      />
    );
  }

  if (!adapter) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF9F6] p-6 text-[#231D1A]">
        <div className="w-full max-w-md rounded-2xl border border-[#E8E2D9] bg-white p-6 text-center shadow-sm">
          <h1 className="font-editorial text-xl font-semibold">
            {adapterError ? 'Could not connect to Holochain' : 'Connecting to Holochain…'}
          </h1>
          <p className="mt-2 text-sm text-[#6B625C]">
            {adapterError ?? 'Establishing a live session with your local Holochain conductor.'}
          </p>
          {adapterError && (
            <button
              type="button"
              onClick={() => setAdapterRetryCount((c) => c + 1)}
              className="mt-4 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
            >
              Retry connection
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`flex min-h-dvh flex-col bg-[#FAF9F6] text-[#231D1A] md:pb-0 ${
        showCompareBar ? 'pb-[calc(var(--tabbar)+72px)] md:pb-16' : 'pb-[var(--tabbar)]'
      }`}
    >
      <Header
        activeView={activeView}
        onSelectView={(view) => {
          setActiveView(view);
          setSelectedListingHash(null);
          setDetailPreviewMode(false);
          setDetailReturnView(null);
          if (view !== 'explore') setMobileMapOpen(false);
          if (view === 'trips' && notifState.unseenGuestUpdates.length > 0) {
            updateNotifState((prev) => ({ ...prev, unseenGuestUpdates: [] }));
          }
        }}
        identityLinks={myIdentityLinks}
        currency={currency}
        onChangeCurrency={handleChangeCurrency}
        savedCount={savedHashes.length}
        upcomingTripsCount={upcomingTripsCount}
        tripsUnreadCount={tripsUnreadCount}
        hostUnreadCount={attention.length}
        messagesUnreadCount={messagesUnreadCount}
        immersive={
          activeView !== 'explore' ? 'none' : selectedDetailMatch ? 'listing' : mobileMapOpen ? 'map' : 'none'
        }
        onBack={() => {
          if (!goBack()) setActiveView('explore');
        }}
      />

      <div
        className={`bg-[#F4EDE4] py-1 text-center text-[11px] text-[#604B37] md:block md:text-xs ${
          activeView === 'explore' && (selectedDetailMatch || mobileMapOpen) ? 'hidden' : ''
        }`}
      >
        Test network · HHT credits have no monetary value
      </div>

      {/* EXPLORE VIEW */}
      {activeView === 'explore' && !selectedDetailMatch && (
        <main className="flex flex-1 flex-col">
          {/* On a phone, search and categories stay in reach while the list scrolls. */}
          <div className="sticky top-0 z-30 border-b border-[#E8E2D9] bg-[#FAF9F6] pt-[var(--safe-top)] md:contents">
          <SearchBar
            activeFilterCount={activeFilterCount}
            onOpenFilters={() => setFiltersOpen(true)}
            destinationLabel={destinationLabel}
            center={center}
            radiusKm={radiusKm}
            dateConfig={dateConfig}
            minGuests={minGuests}
            onSelectDestination={handleSelectDestination}
            onChangeRadius={handleChangeRadius}
            onChangeDateConfig={setDateConfig}
            onChangeMinGuests={setMinGuests}
          />

          <CategoryRibbon
            selectedCategory={selectedCategory}
            onSelectCategory={handleSelectCategory}
            activeFilterCount={activeFilterCount}
            onOpenFilters={() => setFiltersOpen(true)}
            viewMode={viewMode}
            onChangeViewMode={setViewMode}
            resultCount={filteredMatches.length}
            sortBy={sortBy}
            onChangeSort={setSortBy}
          />
          </div>

          {/* Split-Screen (Grid + Sticky Map) OR List-Only / Mobile Full-Screen Map */}
          <div
            className={`mx-auto w-full max-w-[1600px] flex-1 sm:px-6 md:px-6 md:py-5 md:pb-8 lg:px-8 ${
              mobileMapOpen ? '' : 'px-4 py-4 pb-20'
            }`}
          >
            <div
              className={
                viewMode === 'split'
                  ? 'grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(420px,0.85fr)]'
                  : 'w-full'
              }
            >
              {/* Left / Primary: Listings Grid (hidden on mobile when mobileMapOpen is active) */}
              <div className={`w-full min-w-0 ${mobileMapOpen ? 'hidden lg:block' : 'block'}`}>
                <div className="mb-4 flex items-start justify-between gap-3 md:flex-wrap md:items-baseline md:gap-2">
                  <div className="min-w-0">
                    <h1 className="font-editorial text-xl font-semibold text-[#231D1A] sm:text-2xl">
                      Stays near {destinationLabel.split(',')[0]}
                    </h1>
                    <p className="mt-0.5 text-xs text-[#6B625C] tabular-nums">
                      {filteredMatches.length}{' '}
                      {filteredMatches.length === 1 ? 'property' : 'properties'} within {radiusKm} km
                      <span className="md:hidden"> · prices include cleaning</span>
                      <span className="hidden md:inline">
                        {' '}· Prices are stay prices (nights and cleaning); test-network stays are paid in HHT test credits
                      </span>
                    </p>
                  </div>
                  <label className="relative shrink-0 md:hidden">
                    <span className="sr-only">Sort stays</span>
                    <ArrowUpDown
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B625C]"
                      aria-hidden="true"
                    />
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SortOption)}
                      className="h-10 max-w-[9.5rem] appearance-none truncate rounded-full border border-[#E8E2D9] bg-white pl-9 pr-4 font-semibold !text-[13px] text-[#231D1A]"
                    >
                      {SORT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {radiusKm < 500 && filteredMatches.length < 3 && (
                    <button
                      type="button"
                      onClick={() => handleChangeRadius(500)}
                      className="text-xs font-semibold text-[#B86B21] underline underline-offset-2 hover:text-[#9A5718] cursor-pointer"
                    >
                      Expand to regional (500 km)
                    </button>
                  )}
                </div>

                {loadingSearch ? (
                  <div
                    aria-label="Loading stays"
                    className={
                      viewMode === 'list'
                        ? 'grid w-full grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4'
                        : 'grid w-full grid-cols-1 gap-5 sm:grid-cols-2'
                    }
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <div
                        key={n}
                        className="overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white"
                      >
                        <div className="aspect-[4/3] animate-pulse bg-[#EFECE5]" />
                        <div className="space-y-2.5 p-4">
                          <div className="h-3 w-1/2 animate-pulse rounded bg-[#EFECE5]" />
                          <div className="h-4 w-4/5 animate-pulse rounded bg-[#EFECE5]" />
                          <div className="h-3 w-2/3 animate-pulse rounded bg-[#EFECE5]" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : filteredMatches.length === 0 ? (
                  <div className="rounded-2xl border border-[#E8E2D9] bg-white p-10 text-center">
                    <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
                      No stays match those filters in this radius
                    </h2>
                    <p className="mt-1.5 text-sm text-[#6B625C]">
                      Try widening your search radius to 500 km (regional), or reset filters.
                    </p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => handleChangeRadius(500)}
                        className="rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                      >
                        Search 500 km (Regional)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCategory('All');
                          setFilters(DEFAULT_FILTERS);
                          setDateConfig(DEFAULT_DATE_SEARCH_CONFIG);
                          setMinGuests(1);
                          setSortBy('recommended');
                          setFitBoundsVersion((v) => v + 1);
                        }}
                        className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                      >
                        Reset Filters
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="listings-grid"
                    className={
                      viewMode === 'list'
                        ? 'grid w-full grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4'
                        : 'grid w-full grid-cols-1 gap-5 sm:grid-cols-2'
                    }
                  >
                    {filteredMatches.map((match) => {
                      const author = match.record.signed_action.hashed.content.author;
                      const listingReviews = reviewsByHash[match.listing_hash];
                      return (
                        <ListingCard
                          key={match.listing_hash}
                          match={match}
                          photos={photosByHash[match.listing_hash] ?? []}
                          nights={displayNights}
                          checkInUs={exactFilterCheckInUs}
                          checkOutUs={exactFilterCheckOutUs}
                          matchedWindow={matchedWindowByHash[match.listing_hash] ?? null}
                          currency={currency}
                          hostVerified={Boolean(hostVerifiedMap[author])}
                          verifiedReviewCount={listingReviews?.summary.verified_review_count ?? 0}
                          isHovered={hoveredHash === match.listing_hash}
                          isSaved={savedHashes.includes(match.listing_hash)}
                          isCompared={compareHashes.includes(match.listing_hash)}
                          onToggleSave={handleOpenSaveModal}
                          onToggleCompare={toggleCompare}
                          onHover={setHoveredHash}
                          onOpen={openListingDetail}
                        />
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Right: Sticky Split-Screen Map (Desktop) OR Full-Screen Map (Mobile toggle) */}
              {(viewMode === 'split' || mobileMapOpen) && (
                <div
                  className={
                    mobileMapOpen
                      ? viewMode === 'split'
                        ? 'block h-[calc(100dvh-var(--tabbar)-var(--safe-top)-133px)] md:h-[calc(100dvh-310px)] md:min-h-[360px] lg:sticky lg:top-[84px] lg:h-[calc(100vh-236px)] lg:min-h-[520px] lg:max-h-[760px]'
                        : 'block h-[calc(100dvh-var(--tabbar)-var(--safe-top)-133px)] md:h-[calc(100dvh-310px)] md:min-h-[360px] lg:hidden'
                      : 'hidden lg:block lg:sticky lg:top-[84px] lg:h-[calc(100vh-236px)] lg:min-h-[520px] lg:max-h-[760px]'
                  }
                >
                  <MapErrorBoundary>
                    <ExploreMap
                      center={center}
                      radiusKm={radiusKm}
                      matches={filteredMatches}
                      photosByHash={photosByHash}
                      reviewsByHash={reviewsByHash}
                      hostVerifiedMap={hostVerifiedMap}
                      nights={displayNights}
                      checkInUs={exactFilterCheckInUs}
                      checkOutUs={exactFilterCheckOutUs}
                      matchedWindowByHash={matchedWindowByHash}
                      currency={currency}
                      hoveredHash={hoveredHash}
                      selectedHash={selectedListingHash}
                      geohashCells={searchOutput?.geohash_cells ?? []}
                      h3Cells={searchOutput?.h3_cells ?? []}
                      drawIndexCells={drawIndexCells}
                      layoutKey={`${activeView}-${viewMode}-${mobileMapOpen ? 'mobmap' : 'moblist'}-${selectedListingHash ?? 'grid'}`}
                      fitBoundsVersion={fitBoundsVersion}
                      isLoadingMatches={loadingSearch}
                      onHoverListing={setHoveredHash}
                      onSelectListing={openListingDetail}
                      onSearchArea={handleSearchArea}
                      onDropCenterPin={handleDropCenterPin}
                    />
                  </MapErrorBoundary>
                </div>
              )}
            </div>
          </div>

          {/* Floating Mobile Map / List Toggle Pill anchored above bottom nav */}
          <button
            type="button"
            data-testid="mobile-map-toggle"
            onClick={() => setMobileMapOpen((prev) => !prev)}
            className={`fixed left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#2B2320] px-5 py-3 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(35,29,26,0.28)] transition-transform hover:bg-[#1A1513] active:scale-95 cursor-pointer lg:hidden ${
              showCompareBar
                ? 'bottom-[calc(var(--tabbar)+86px)] md:bottom-[90px]'
                : 'bottom-[calc(var(--tabbar)+16px)] md:bottom-6'
            }`}
          >
            {mobileMapOpen ? (
              <>
                <List className="h-4 w-4" aria-hidden="true" />
                <span>List</span>
              </>
            ) : (
              <>
                <MapIcon className="h-4 w-4" aria-hidden="true" />
                <span>Map</span>
              </>
            )}
          </button>
        </main>
      )}

      {/* LISTING DETAIL VIEW */}
      {activeView === 'explore' && selectedDetailMatch && (
        <main className="flex-1">
          <ListingDetail
            key={adapter.myAgent + selectedDetailMatch.listing_hash}
            agreements={adapter.agreements}
            onRequested={refreshAll}
            match={selectedDetailMatch}
            photos={photosByHash[selectedDetailMatch.listing_hash] ?? []}
            reviews={
              reviewsByHash[selectedDetailMatch.listing_hash] ?? {
                reviews: [],
                summary: { review_count: 0, average_rating: null, verified_review_count: 0 },
              }
            }
            busyRanges={
              busyRangesByHash[selectedDetailMatch.listing_hash] ??
              selectedDetailMatch.busy_ranges
            }
            pendingRequestsForListing={myBookings.filter(
              (b) =>
                b.request.listing_hash === selectedDetailMatch.listing_hash && b.response === null,
            )}
            myAgent={adapter.myAgent}
            currency={currency}
            hostVerified={Boolean(
              hostVerifiedMap[selectedDetailMatch.record.signed_action.hashed.content.author],
            )}
            hostVaultAgent={
              hostVerifiedMap[selectedDetailMatch.record.signed_action.hashed.content.author] ??
              null
            }
            isSaved={savedHashes.includes(selectedDetailMatch.listing_hash)}
            onToggleSave={handleOpenSaveModal}
            initialCheckInUs={detailPrefillWindow?.checkInUs ?? exactFilterCheckInUs}
            initialCheckOutUs={detailPrefillWindow?.checkOutUs ?? exactFilterCheckOutUs}
            initialGuests={minGuests}
            previewMode={detailPreviewMode}
            onBack={() => {
              if (goBack()) return;
              const targetView = detailReturnView ?? 'explore';
              setSelectedListingHash(null);
              setDetailPrefillWindow(null);
              setDetailPreviewMode(false);
              setDetailReturnView(null);
              if (targetView !== 'explore') setActiveView(targetView);
            }}
            onRequestBooking={async (payload) => {
              const record = await adapter.requestBooking(payload);
              await refreshAll();
              showToast('Booking request sent to host.');
              return record.signed_action.hashed.hash;
            }}
            onGoToTrips={(hash) => {
              setTripTarget(hash);
              setSelectedListingHash(null);
              setDetailPrefillWindow(null);
              setActiveView('trips');
            }}
            onContactHost={() =>
              setOpenConversation({
                target: { type: 'Enquiry', listing_hash: selectedDetailMatch.listing_hash, guest: adapter.myAgent },
                title: selectedDetailMatch.listing.title,
                heading: 'Ask the host',
              })
            }
          />
        </main>
      )}

      {/* SAVED TRIP LISTS VIEW */}
      {activeView === 'saved' && (
        <main className="flex-1">
          <SavedView agent={adapter.myAgent} key={adapter.myAgent}
            tripLists={savedTripLists}
            allMatchesByHash={mergedMatchesByHash}
            photosByHash={photosByHash}
            reviewsByHash={reviewsByHash}
            hostVerifiedMap={hostVerifiedMap}
            nights={displayNights}
            currency={currency}
            compareHashes={compareHashes}
            onOpenSaveModal={handleOpenSaveModal}
            onCreateTripList={handleCreateTripList}
            onRenameTripList={handleRenameTripList}
            onDeleteTripList={handleDeleteTripList}
            onToggleCompare={toggleCompare}
            onOpenListing={(h) => openListingDetail(h)}
            onExplore={() => setActiveView('explore')}
          />
        </main>
      )}

      {/* TRIPS VIEW */}
      {activeView === 'trips' && (
        <main className="flex-1">
          <TripsView target={tripTarget}
            key={`${adapter.myAgent}:${adapterAgentVersion}`}
            adapter={adapter}
            bookings={myBookings}
            listingsByHash={allListingsLookup}
            photosByHash={photosByHash}
            reviewedBookingHashes={reviewedBookingHashes}
            identityLinks={myIdentityLinks}
            currency={currency}
            unreadMessagesByThread={unreadMessagesByThread}
            onOpenConversation={openBookingConversation}
            onOpenListing={(h) => openListingDetail(h)}
            onOpenIdentity={() => setActiveView('account')}
            onReviewSubmitted={refreshAll}
            onToast={showToast}
          />
        </main>
      )}

      {/* HOST DASHBOARD */}
      {activeView === 'host' && (
        <main className="flex-1">
          <Suspense
            fallback={
              <div role="status" className="mx-auto max-w-6xl px-6 py-16 text-sm text-[#6B625C]">
                Loading your hosting dashboard…
              </div>
            }
          >
            <HostDashboard attention={attention}
              key={`${adapter.myAgent}:${adapterAgentVersion}`}
              adapter={adapter}
              myListings={myListings}
              incomingRequests={incomingRequests}
              photosByHash={photosByHash}
              busyRangesByHash={busyRangesByHash}
              bookingBusyByHash={bookingBusyByHash}
              hostBlockedByHash={hostBlockedByHash}
              currency={currency}
              showDevDetails={drawIndexCells}
              unreadMessagesByThread={unreadMessagesByThread}
              onOpenConversation={openBookingConversation}
              onDismissCancellation={handleDismissCancellation}
              onRefresh={refreshAll}
              onOpenListing={(h) => openListingDetail(h)}
              onPreviewListing={(h) => openListingPreview(h)}
              onToast={showToast}
            />
          </Suspense>
        </main>
      )}

      {/* PRIVATE MESSAGES */}
      {activeView === 'messages' && (
        <main className="flex-1">
          <MessagesInbox
            photosByHash={photosByHash}
            conversations={conversations}
            loading={!conversationsLoaded}
            error={conversationsError}
            listingsByHash={allListingsLookup}
            bookingsByHash={Object.fromEntries(
              [...myBookings, ...incomingRequests].map((b) => [b.request_hash, b] as const),
            )}
            onOpen={openSummaryConversation}
            syncedAt={conversationsSyncedAt}
            checking={checkingMessages}
            onCheckNow={() => {
              if (checkingMessages) return;
              setCheckingMessages(true);
              void refreshConversations(hostedRequestSet(), true).finally(() => setCheckingMessages(false));
            }}
          />
        </main>
      )}

      {openConversation && (
        <PrivateConversationDrawer
          key={JSON.stringify(openConversation.target)}
          adapter={adapter}
          conversation={openConversation}
          onClose={() => setOpenConversation(null)}
          onOpen={setOpenConversation}
          onRead={() => void refreshConversations(hostedRequestSet(), false)}
          onToast={showToast}
        />
      )}

      {/* TRAVEL WALLET VIEW */}
      {activeView === 'wallet' && (
        <main className="flex-1">
          <WalletPage
            snapshot={wallet.snapshot}
            isLoading={wallet.isLoading}
            isRefreshing={wallet.isRefreshing}
            isStale={wallet.isStale}
            canUseMockScenarios={wallet.canUseMockScenarios}
            mockScenarioId={wallet.mockScenarioId}
            isCollectingPayouts={wallet.isCollectingPayouts}
            collectionProgress={wallet.collectionProgress}
            lastCollectionResult={wallet.lastCollectionResult}
            connectionStatus={walletConnection.connection}
            diagnostics={walletConnection.diagnostics}
            connectionBusy={walletConnection.busy}
            onReconnect={() => {
              void walletConnection.reconnect().then((next) => {
                if (next.state === 'Connected' || next.state === 'Synchronising') {
                  void wallet.refresh({ forceReconnect: true, syncBookings: true });
                }
              });
            }}
            onRetrySetup={() => handleReopenOnboarding(4)}
            onResumeOnboarding={() =>
              handleReopenOnboarding(
                onboardingProgress.interrupted ? onboardingProgress.currentStep : 3,
              )
            }
            onRequestTestCredits={() => walletConnection.requestTestCredits()}
            onCollectPayouts={() => void wallet.collectPayouts()}
            onSelectMockScenario={wallet.setMockScenarioId}
            onRefresh={() =>
              void wallet.refresh({
                forceReconnect:
                  wallet.snapshot?.status === 'error' ||
                  wallet.snapshot?.status === 'disconnected',
                syncBookings: true,
              })
            }
            onOpenBooking={handleOpenBookingFromWallet}
          />
        </main>
      )}

      {/* ACCOUNT DASHBOARD */}
      {activeView === 'account' && (
        <main className="flex-1">
          <AccountDashboard
            myAgent={adapter.myAgent}
            identityLinks={myIdentityLinks}
            myListings={myListings}
            upcomingTripsCount={upcomingTripsCount}
            pendingHostCount={pendingHostCount}
            savedCount={savedHashes.length}
            currency={currency}
            onboardingPreferences={onboardingPrefs}
            walletSnapshot={wallet.snapshot}
            walletLoading={wallet.isLoading}
            diagnostics={walletConnection.diagnostics}
            isMockMode={!inLauncherEnv && wallet.canUseMockScenarios}
            latencyMs={latencyMs}
            drawIndexCells={drawIndexCells}
            onChangeCurrency={handleChangeCurrency}
            onChangeExperience={handleChangeExperience}
            onReopenOnboarding={() =>
              handleReopenOnboarding(
                onboardingProgress.interrupted ? onboardingProgress.currentStep : 1,
              )
            }
            onOpenWallet={() => setActiveView('wallet')}
            onOpenTrips={() => setActiveView('trips')}
            onOpenSaved={() => setActiveView('saved')}
            onOpenHosting={() => setActiveView('host')}
            onLinkIdentity={async () => {
              await adapter.simulateFlowstaVaultLink();
              await refreshAll();
              showToast('Flowsta identity linked.');
            }}
            onRevokeLink={async (attestationHash) => {
              await adapter.revokeLink(attestationHash);
              await refreshAll();
              showToast('Flowsta identity unlinked.');
            }}
            onToggleLatency={() => {
              const next = latencyMs === 0 ? 500 : 0;
              adapter.setSimulatedLatencyMs(next);
              setLatencyMs(next);
              showToast(`Simulated network latency set to ${next}ms.`);
            }}
            desktopBridge={desktopBridge}
            onOpenAbout={() => setAboutModalOpen(true)}
            onNotify={showToast}
            onToggleDrawIndexCells={() => {
              setDrawIndexCells((prev) => !prev);
              setSelectedListingHash(null);
              setActiveView('explore');
              setViewMode('split');
            }}
            onResetDemo={() => {
              adapter.resetDemoState();
              setSelectedCategory('All');
              setFilters(DEFAULT_FILTERS);
              setDrawIndexCells(false);
              setCenter(DEFAULT_CENTER);
              setDestinationLabel(DEFAULT_DESTINATION);
              setRadiusKm(15);
              setDateConfig(DEFAULT_DATE_SEARCH_CONFIG);
              setMinGuests(1);
              setSortBy('recommended');
              setSelectedListingHash(null);
              setDetailPrefillWindow(null);
              setMobileMapOpen(false);
              setCurrency('GBP');
              setCompareHashes([]);
              setCompareModalOpen(false);
              void adapter.getSavedTripLists().then(setSavedTripLists);
              refreshAll();
              showToast('Reset demo stays to initial 14 European homes.');
            }}
          />
        </main>
      )}

      <Footer />

      {/* Sticky Compare Bar */}
      {showCompareBar && (
        <CompareBar
          items={compareItems}
          photosByHash={photosByHash}
          onRemove={toggleCompare}
          onClear={() => {
            setCompareHashes([]);
            setCompareModalOpen(false);
          }}
          onOpenCompare={() => setCompareModalOpen(true)}
        />
      )}

      {/* Modals & Drawers */}
      <SaveToListModal
        open={Boolean(saveModalListingHash)}
        listingHash={saveModalListingHash}
        listingTitle={saveModalTitle}
        tripLists={savedTripLists}
        photosByHash={photosByHash}
        onToggleInList={handleToggleInTripList}
        onCreateListAndAdd={handleCreateListAndAdd}
        onClose={() => setSaveModalListingHash(null)}
      />

      <CompareModal
        agent={adapter.myAgent}
        key={adapter.myAgent}
        checkIn={exactFilterCheckInUs}
        checkOut={exactFilterCheckOutUs}
        guests={minGuests}
        open={compareModalOpen}
        items={compareItems}
        photosByHash={photosByHash}
        reviewsByHash={reviewsByHash}
        hostVerifiedMap={hostVerifiedMap}
        nights={displayNights}
        currency={currency}
        onRemove={toggleCompare}
        onOpenListing={(h) => openListingDetail(h)}
        onClose={() => setCompareModalOpen(false)}
      />

      <FiltersModal
        open={filtersOpen}
        filters={filters}
        currency={currency}
        getMatchCount={getDraftFilterMatchCount}
        onClose={() => setFiltersOpen(false)}
        onApply={(next) => {
          setFilters(next);
          setFitBoundsVersion((v) => v + 1);
        }}
        onReset={() => {
          setFilters(DEFAULT_FILTERS);
          setFitBoundsVersion((v) => v + 1);
        }}
      />

      <OnboardingModal
        open={onboardingOpen}
        initialStep={onboardingProgress.interrupted ? onboardingProgress.currentStep : 1}
        preferences={onboardingPrefs}
        identityLinks={myIdentityLinks}
        walletSnapshot={wallet.snapshot}
        connection={walletConnection.connection}
        isMockMode={!inLauncherEnv && wallet.canUseMockScenarios}
        onLinkIdentity={async () => {
          await adapter.simulateFlowstaVaultLink();
          await refreshAll();
          showToast('Flowsta identity linked.');
        }}
        onSetIdentity={(handle, displayName) => walletConnection.setIdentity(handle, displayName)}
        onValidateInvite={(rawInvite) => walletConnection.validateInvite(rawInvite)}
        onProvisionWallet={(input) => walletConnection.provisionAndConnect(input)}
        onRequestTestCredits={() => walletConnection.requestTestCredits()}
        onRefreshWallet={() =>
          wallet.refresh({ forceReconnect: true, syncBookings: true })
        }
        onStepChange={handleOnboardingStepChange}
        onComplete={handleCompleteOnboarding}
        onSkip={handleSkipOnboarding}
      />

      <AboutHomesDemoModal
        open={aboutModalOpen}
        info={desktopInfo}
        onClose={() => setAboutModalOpen(false)}
      />

      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className={`fixed inset-x-4 z-[80] flex flex-col sm:left-auto sm:max-w-sm gap-2 ${
            showCompareBar
              ? 'bottom-[calc(var(--tabbar)+84px)] md:bottom-20'
              : 'bottom-[calc(var(--tabbar)+16px)] md:bottom-5'
          }`}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`rounded-xl px-4 py-3 text-xs font-medium text-white shadow-lg ${
                t.isError ? 'bg-[#C83E37]' : 'bg-[#2B2320]'
              }`}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
