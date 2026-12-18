import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Coins,
  Copy,
  EyeOff,
  ImagePlus,
  Inbox,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  Plus,
  Search,
  Send,
  Star,
  Tag,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  formatRangeShort,
  formatUnixUsDate,
  hasBusyConflict,
  isDayBusy,
  isoDateToUnixUs,
  relativeIsoDate,
  US_PER_DAY,
} from '../lib/dates';
import { formatMoney, getCurrencyOption, type CurrencyCode, type PriceCurrency } from '../lib/currency';
import { formatCalendarCellPrice, getNightlyDayQuote } from '../lib/pricing';
import { checkPricingConfig, toCents } from '../lib/pricingValidation';
import { CANCELLATION_POLICY_TIERS } from '../lib/cancellation';
import { HostLocationPicker } from './HostLocationPicker';
import { PricingOffersManager } from './PricingOffersManager';
import { PropertyAreaMap } from './PropertyAreaMap';
import { EMPTY_LOCATION, fixedLocation, locationProblem, type LocationDraft } from '../lib/locationDraft';
import { parseAreaLabel, reverseGeocodePlace } from '../lib/geocode';
import { draftFromExtras, offerStatus, loadPausedOffers } from '../lib/offers';
import {
  DEFAULT_PUBLIC_AREA_RESOLUTION,
  EMPTY_PRIVATE_DETAILS,
  type PrivateDetailsInput,
  type PublicAreaResolution,
} from '../adapters/privateLocation';
import {
  formatPublicAreaLabel,
  getPublicPrivacyLevel,
  hasPreciseLocationWarning,
} from '../features/privateArrival/publicPrivacy';
import { PublicPrivacySelector } from '../features/privateArrival/PublicPrivacySelector';
import { PrivatePropertyDetailsModal } from '../features/privateArrival/PrivatePropertyDetailsModal';
import { HostBookingSharingPanel } from '../features/privateArrival/HostBookingSharingPanel';
import { HostOverviewBar, type OverviewDestination } from '../features/hostManagement/HostOverviewBar';
import {
  HidePropertyModal,
  RestoreReplacedPropertyModal,
} from '../features/hostManagement/HidePropertyModal';
import { PropertyVisibilityToggle } from '../features/hostManagement/PropertyVisibilityToggle';
import { PropertyCardActions } from '../features/hostManagement/PropertyCardActions';
import { PropertyCompletenessPanel } from '../features/hostManagement/PropertyCompletenessPanel';
import {
  bookingMatchesHostFilter,
  computeHostOverviewMetrics,
  filterHostListings,
  formatHiddenPropertiesNotice,
  hostBookingFilterLabel,
  type HostBookingFilter,
  type HostPropertyFilter,
} from '../features/hostManagement/hostMetrics';
import {
  evaluatePropertyCompleteness,
  type CompletenessTarget,
  type PrivateArrivalSummary,
} from '../features/hostManagement/propertyCompleteness';
import {
  clearListingReplaced,
  loadReplacedListings,
  markListingReplaced,
  type ReplacedListingMeta,
} from '../features/hostManagement/replacedListings';
import { publicArea } from '../lib/publicArea';
import { settlementUnit } from '../features/payment/SettlementNotice';
import { PhotoImg } from './PhotoImg';
import { shortKey } from './Header';
import { AVAILABLE_AMENITIES } from './FiltersModal';
import type {
  ActionHash,
  BookingMessage,
  BookingView,
  BusyRange,
  CancellationPolicy,
  HoloHomesAdapter,
  ListingCategory,
  ListingDiscounts,
  ListingPhoto,
  ListingView,
} from '../adapters/HoloHomesAdapter';
import { AcceptWithEscrowButton, EscrowPanel } from '../unyt/EscrowPanel';
import { hostGroup, lifecycleOf, statusBadge, statusExplanation, TONE_TEXT, type HostGroup } from '../lib/bookingLifecycle';
import { LifecycleBadge } from './LifecycleBadge';
import { CancelBookingDialog } from './CancelBookingDialog';

type HostTab = 'listings' | 'requests' | 'calendar';

type HostDashboardProps = {
  adapter: HoloHomesAdapter;
  myListings: ListingView[];
  incomingRequests: BookingView[];
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  busyRangesByHash: Record<ActionHash, BusyRange[]>;
  bookingBusyByHash: Record<ActionHash, BusyRange[]>;
  hostBlockedByHash: Record<ActionHash, BusyRange[]>;
  currency: CurrencyCode;
  showDevDetails?: boolean;
  unreadMessagesByThread?: Record<ActionHash, number>;
  unseenCancelledHashes?: ReadonlySet<ActionHash>;
  messagesVersion?: number;
  onMarkThreadRead?: (threadHash: ActionHash, upToTsUs?: number) => void;
  onDismissCancellation?: (requestHash: ActionHash) => void;
  onRefresh: () => Promise<void>;
  onOpenListing: (hash: ActionHash) => void;
  onPreviewListing?: (hash: ActionHash) => void;
  onToast: (msg: string, isError?: boolean) => void;
};

type UploadedDraftPhoto = {
  id: string;
  storageUrl: string;
  contentHash: string;
  caption: string;
  isCover: boolean;
  isExisting?: boolean;
};

type Step2Errors = {
  title?: string;
  nightlyRate?: string;
  description?: string;
};

const SAMPLE_STOCK_PHOTOS = [
  {
    url: '/src/assets/images/lisbon_loft_living_1796428410688.jpg',
    caption: 'Sunlit limestone living space',
  },
  {
    url: '/src/assets/images/lisbon_terrace_view_1796428409744.jpg',
    caption: 'Golden hour terrace overlooking terracotta roofs',
  },
  {
    url: '/src/assets/images/amsterdam_canal_kitchen_1796428411970.jpg',
    caption: 'Open travertine kitchen and oak dining table',
  },
  {
    url: '/src/assets/images/edinburgh_georgian_bedroom_1796428411875.jpg',
    caption: 'Calm bedroom dressed in Belgian linen',
  },
];

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function buildMonthGrid(year: number, monthIndex: number): (string | null)[] {
  const firstDay = new Date(Date.UTC(year, monthIndex, 1));
  const startDow = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: (string | null)[] = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(
      `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    );
  }
  return cells;
}

export function HostDashboard({
  adapter,
  myListings,
  incomingRequests,
  photosByHash,
  busyRangesByHash,
  bookingBusyByHash,
  hostBlockedByHash,
  currency,
  showDevDetails = false,
  unreadMessagesByThread = {},
  unseenCancelledHashes,
  messagesVersion = 0,
  onMarkThreadRead,
  onDismissCancellation,
  onRefresh,
  onOpenListing,
  onPreviewListing,
  onToast,
}: HostDashboardProps) {
  const [activeTab, setActiveTab] = useState<HostTab>('listings');
  const [propertyFilter, setPropertyFilter] = useState<HostPropertyFilter>('all');
  const [propertySearch, setPropertySearch] = useState('');
  const [bookingFilter, setBookingFilter] = useState<HostBookingFilter>('all');
  const [bookingListingFilter, setBookingListingFilter] = useState<ActionHash | null>(null);
  const [hideTarget, setHideTarget] = useState<ListingView | null>(null);
  const [restoreReplacedTarget, setRestoreReplacedTarget] = useState<{
    item: ListingView;
    info: ReplacedListingMeta;
  } | null>(null);
  const [togglingHash, setTogglingHash] = useState<ActionHash | null>(null);
  const [replacedListings, setReplacedListings] = useState<Record<ActionHash, ReplacedListingMeta>>(() =>
    loadReplacedListings(adapter.myAgent ?? ''),
  );
  const [privateSummaryByHash, setPrivateSummaryByHash] = useState<
    Record<ActionHash, PrivateArrivalSummary>
  >({});
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [editingListing, setEditingListing] = useState<ListingView | null>(null);

  // Wizard state. A new listing starts with no location: the host sets it (no default city).
  const [wLoc, setWLoc] = useState<LocationDraft>(EMPTY_LOCATION);
  const [wResolution, setWResolution] = useState<PublicAreaResolution>(DEFAULT_PUBLIC_AREA_RESOLUTION);
  const [wPrivateDetails, setWPrivateDetails] = useState<PrivateDetailsInput>({ ...EMPTY_PRIVATE_DETAILS });
  const [wPrivateFormOpen, setWPrivateFormOpen] = useState(false);
  /** The host confirmed, on the last step, that the pin and public preview are accurate. */
  const [wLocationAck, setWLocationAck] = useState(false);
  /** Set when this wizard publishes a replacement for a listing at another location. */
  const [replacing, setReplacing] = useState<ListingView | null>(null);
  const [archiveReplaced, setArchiveReplaced] = useState(true);
  const [locationStepError, setLocationStepError] = useState<string | null>(null);
  const [wTitle, setWTitle] = useState('');
  const [wDescription, setWDescription] = useState('');
  const [wMaxGuests, setWMaxGuests] = useState(4);
  const [wBedrooms, setWBedrooms] = useState(2);
  const [wBathrooms, setWBathrooms] = useState(1);
  const [wPropertyType, setWPropertyType] = useState('Entire apartment');
  const [wCategory, setWCategory] = useState<ListingCategory>('City Loft');
  const [wPolicy, setWPolicy] = useState<CancellationPolicy>('Flexible');
  const [wNightlyRateInput, setWNightlyRateInput] = useState('125');
  /** The currency the host sets this listing's prices in (and is paid in through escrow). */
  const [wPriceCurrency, setWPriceCurrency] = useState<PriceCurrency>('GBP');
  const [wCleaningFee, setWCleaningFee] = useState(25);
  const [wAcceptsHf, setWAcceptsHf] = useState(true);
  const [wNightlyHf, setWNightlyHf] = useState<string>('');
  const [wWeekendPct, setWWeekendPct] = useState<number>(15);
  const [wWeeklyPct, setWWeeklyPct] = useState<number>(10);
  const [wMonthlyPct, setWMonthlyPct] = useState<number>(20);
  const [wOfferLabel, setWOfferLabel] = useState<string>('');
  const [wOfferPercent, setWOfferPercent] = useState<number>(0);
  const [wAmenities, setWAmenities] = useState<string[]>(['Fast Wi-Fi', 'Full Kitchen']);
  const [wPhotos, setWPhotos] = useState<UploadedDraftPhoto[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [step2Errors, setStep2Errors] = useState<Step2Errors>({});

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const nightlyInputRef = useRef<HTMLInputElement | null>(null);
  const descriptionInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Request response notes keyed by request_hash
  const [responseNotes, setResponseNotes] = useState<Record<string, string>>({});
  const [decidingHash, setDecidingHash] = useState<string | null>(null);

  // Host P2P messages drawer & upcoming booking cancellation modal
  const [messageBooking, setMessageBooking] = useState<BookingView | null>(null);
  const [threadMessages, setThreadMessages] = useState<BookingMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draftMessage, setDraftMessage] = useState('');
  const [sendingMessage, setSendingMessage] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<BookingView | null>(null);
  const [offersFor, setOffersFor] = useState<ListingView | null>(null);
  const [privateDetailsFor, setPrivateDetailsFor] = useState<ListingView | null>(null);

  // Any change to the location (pin, name, or privacy resolution) needs confirmation again.
  useEffect(() => {
    setWLocationAck(false);
  }, [wLoc.point?.lat, wLoc.point?.lng, wLoc.label, wResolution]);

  // Prefill private street/town/country from geocoder suggestion when setting a new location
  useEffect(() => {
    if (editingListing || wLoc.status !== 'confirmed') return;
    setWPrivateDetails((prev) => ({
      ...prev,
      street_address: prev.street_address || wLoc.privateSuggestion?.street || '',
      property_number: prev.property_number || wLoc.privateSuggestion?.houseNumber || '',
      postcode: prev.postcode || wLoc.privateSuggestion?.postcode || '',
      locality: prev.locality || wLoc.address?.city || '',
      country: prev.country || wLoc.address?.country || '',
    }));
  }, [editingListing, wLoc.status, wLoc.point?.lat, wLoc.point?.lng, wLoc.address, wLoc.privateSuggestion]);

  useEffect(() => {
    if (!messageBooking) return;
    let active = true;
    setLoadingMessages(true);
    adapter
      .getBookingMessages(messageBooking.request_hash)
      .then((list) => {
        if (!active) return;
        setThreadMessages(list);
        const latestTs = list.reduce((max, m) => Math.max(max, m.sent_at), 0);
        onMarkThreadRead?.(messageBooking.request_hash, Math.max(latestTs, Date.now() * 1000));
      })
      .finally(() => {
        if (active) setLoadingMessages(false);
      });
    return () => {
      active = false;
    };
  }, [adapter, messageBooking, messagesVersion, onMarkThreadRead]);

  const handleSendHostMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageBooking || !draftMessage.trim()) return;
    setSendingMessage(true);
    try {
      const sent = await adapter.sendBookingMessage(messageBooking.request_hash, draftMessage);
      setThreadMessages((prev) => [...prev, sent]);
      setDraftMessage('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send message', true);
    } finally {
      setSendingMessage(false);
    }
  };

  // Availability, Per-Day Pricing & iCal state
  const [selectedCalListing, setSelectedCalListing] = useState<string>(
    myListings[0]?.listing_hash ?? '',
  );
  const [calMode, setCalMode] = useState<'block' | 'price'>('block');
  const [editingPriceIso, setEditingPriceIso] = useState<string | null>(null);
  const [editingPriceValue, setEditingPriceValue] = useState<string>('');
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() };
  });
  const [icalImportUrl, setIcalImportUrl] = useState('');


  // Click-and-drag availability blocking state
  const [dragState, setDragState] = useState<{
    mode: 'block' | 'unblock';
    startIso: string;
    currentIso: string;
  } | null>(null);
  const dragStateRef = useRef(dragState);
  dragStateRef.current = dragState;

  // Sync per-agent replaced metadata and private-completeness flags when identity changes.
  useEffect(() => {
    setReplacedListings(loadReplacedListings(adapter.myAgent ?? ''));
    setPrivateSummaryByHash({});
  }, [adapter.myAgent]);

  useEffect(() => {
    let active = true;
    const loadSummaries = async () => {
      if (!adapter.getMyPrivatePropertyDetails || myListings.length === 0) return;
      const entries = await Promise.all(
        myListings.map(async (item): Promise<[ActionHash, PrivateArrivalSummary] | null> => {
          try {
            const [priv, acc] = await Promise.all([
              adapter.getMyPrivatePropertyDetails!(item.listing_hash),
              adapter.getMyAccessDetails ? adapter.getMyAccessDetails(item.listing_hash) : Promise.resolve(null),
            ]);
            return [
              item.listing_hash,
              {
                loaded: true,
                hasPrivateAddress: Boolean(
                  priv && (priv.street_address.trim() || priv.arrival_instructions.trim()),
                ),
                hasAccessDetails: Boolean(acc && acc.access_instructions.trim()),
              },
            ];
          } catch {
            return null;
          }
        }),
      );
      if (!active) return;
      setPrivateSummaryByHash((prev) => {
        const next = { ...prev };
        for (const pair of entries) {
          if (pair) next[pair[0]] = pair[1];
        }
        return next;
      });
    };
    void loadSummaries();
    return () => {
      active = false;
    };
  }, [adapter, myListings]);

  const overviewMetrics = useMemo(
    () => computeHostOverviewMetrics(myListings, incomingRequests),
    [myListings, incomingRequests],
  );

  const filteredListings = useMemo(
    () => filterHostListings(myListings, propertyFilter, propertySearch),
    [myListings, propertyFilter, propertySearch],
  );

  const hiddenPropertiesNotice = useMemo(
    () => formatHiddenPropertiesNotice(overviewMetrics.hiddenProperties),
    [overviewMetrics.hiddenProperties],
  );

  const scopedRequests = useMemo(() => {
    return incomingRequests.filter((r) => {
      if (bookingListingFilter && r.request.listing_hash !== bookingListingFilter) return false;
      return bookingMatchesHostFilter(r, bookingFilter);
    });
  }, [incomingRequests, bookingFilter, bookingListingFilter]);

  const pendingRequests = useMemo(
    () => scopedRequests.filter((r) => r.response === null),
    [scopedRequests],
  );
  const decidedRequests = useMemo(
    () => scopedRequests.filter((r) => r.response !== null),
    [scopedRequests],
  );
  // Decided bookings by where they stand: anything with money or dates in motion is Active.
  const decidedGroups = useMemo(
    () =>
      (['Active', 'Past', 'Closed'] as HostGroup[])
        .map((group) => ({
          group,
          items: decidedRequests.filter((r) => hostGroup(lifecycleOf(r)) === group),
        }))
        .filter((g) => g.items.length > 0),
    [decidedRequests],
  );

  const listingsMap = useMemo(() => {
    const map: Record<string, ListingView> = {};
    for (const l of myListings) map[l.listing_hash] = l;
    return map;
  }, [myListings]);

  const activeCalHash =
    selectedCalListing && listingsMap[selectedCalListing]
      ? selectedCalListing
      : myListings[0]?.listing_hash ?? '';

  const activeCalListingView = activeCalHash ? listingsMap[activeCalHash] : undefined;
  /** The calendar's listing currency: custom day prices are set in it. */
  const calCurrency: PriceCurrency = activeCalListingView?.listing.extras?.price_currency ?? 'GBP';

  // Leave any day-price edit when switching the calendar's listing.
  useEffect(() => {
    setEditingPriceIso(null);
  }, [activeCalHash, activeCalListingView?.record.signed_action.hashed.hash]);

  const resetWizard = () => {
    setEditingListing(null);
    setReplacing(null);
    setArchiveReplaced(true);
    setLocationStepError(null);
    setWizardStep(1);
    setWLoc(EMPTY_LOCATION);
    setWResolution(DEFAULT_PUBLIC_AREA_RESOLUTION);
    setWPrivateDetails({ ...EMPTY_PRIVATE_DETAILS });
    setWPrivateFormOpen(false);
    setWLocationAck(false);
    setWTitle('');
    setWDescription('');
    setWMaxGuests(4);
    setWBedrooms(2);
    setWBathrooms(1);
    setWPropertyType('Entire apartment');
    setWCategory('City Loft');
    setWPolicy('Flexible');
    setWNightlyRateInput('125');
    setWPriceCurrency('GBP');
    setWCleaningFee(25);
    setWAcceptsHf(true);
    setWNightlyHf('');
    setWWeekendPct(15);
    setWWeeklyPct(10);
    setWMonthlyPct(20);
    setWOfferLabel('');
    setWOfferPercent(0);
    setWAmenities(['Fast Wi-Fi', 'Full Kitchen']);
    setWPhotos([]);
    setStep2Errors({});
  };

  /** Fills the wizard from a listing (to edit it, or to start its replacement). */
  const prefillFrom = (item: ListingView, asExistingPhotos: boolean) => {
    const ex = item.listing.extras;
    const existingPhotos = photosByHash[item.listing_hash] ?? [];
    setWizardStep(1);
    setLocationStepError(null);
    setWTitle(item.listing.title);
    setWDescription(item.listing.description);
    setWMaxGuests(item.listing.max_guests);
    setWBedrooms(ex?.bedrooms ?? 1);
    setWBathrooms(ex?.bathrooms ?? 1);
    setWPropertyType(ex?.property_type ?? 'Entire apartment');
    setWCategory(ex?.category ?? 'City Loft');
    setWPolicy(ex?.cancellation_policy ?? 'Flexible');
    setWNightlyRateInput(String(ex?.nightly_price ?? 110));
    setWPriceCurrency(ex?.price_currency ?? 'GBP');
    setWCleaningFee(ex?.cleaning_fee ?? 0);
    setWAcceptsHf(Boolean(ex?.accepts_holofuel));
    setWNightlyHf(ex?.nightly_price_hf ? String(ex.nightly_price_hf) : '');
    setWWeekendPct(ex?.weekend_multiplier ? Math.round((ex.weekend_multiplier - 1) * 100) : 0);
    setWWeeklyPct(ex?.discounts?.weekly_percent ?? 0);
    setWMonthlyPct(ex?.discounts?.monthly_percent ?? 0);
    setWOfferLabel(ex?.discounts?.special_offer?.label ?? '');
    setWOfferPercent(ex?.discounts?.special_offer?.percent ?? 0);
    setWAmenities(ex?.amenities ?? []);
    setWPhotos(
      existingPhotos.map((p, i) => ({
        id: `existing-${p.content_hash}-${i}`,
        storageUrl: p.storage_url,
        contentHash: p.content_hash,
        caption: p.caption,
        isCover: p.is_cover,
        isExisting: asExistingPhotos,
      })),
    );
    setStep2Errors({});
  };

  const openEditWizard = (item: ListingView, initialStep: 1 | 2 | 3 = 1) => {
    prefillFrom(item, true);
    setWizardStep(initialStep);
    setEditingListing(item);
    setReplacing(null);
    // A published listing's location is fixed (the integrity zome refuses a change).
    setWLoc(fixedLocation(item.listing.location, item.listing.extras?.neighborhood));
    setWizardOpen(true);
  };

  /**
   * Starts a replacement listing at a new location, with this listing's details, prices and
   * photos. The old listing (and its bookings and reviews) is archived after publishing, if the
   * host keeps that option.
   */
  const startReplacement = (item: ListingView) => {
    prefillFrom(item, false);
    setEditingListing(null);
    setReplacing(item);
    setArchiveReplaced(true);
    setWLoc(EMPTY_LOCATION);
    setWResolution(DEFAULT_PUBLIC_AREA_RESOLUTION);
    setWPrivateDetails({ ...EMPTY_PRIVATE_DETAILS });
    setWPrivateFormOpen(false);
    setWLocationAck(false);
    setWizardOpen(true);
  };

  /** Looks up the place name for a published listing's fixed pin again (the name only). */
  const refreshFixedLabel = async () => {
    const point = wLoc.point;
    if (!point || wLoc.status !== 'fixed') return;
    try {
      const place = await reverseGeocodePlace(point.lat, point.lng);
      if (!place?.areaLabel) {
        onToast('No place name was found for this pin.', true);
        return;
      }
      setWLoc((d) => (d.status === 'fixed' ? { ...d, label: place.areaLabel!, query: place.areaLabel!, address: place.address ?? null } : d));
      onToast(`Place name for the pin: ${place.areaLabel}. Save changes to publish it.`);
    } catch {
      onToast('The place name could not be looked up. Check your connection and try again.', true);
    }
  };

  /** The location step's checks for a new listing; null when it may continue. */
  const newListingLocationProblem = (): string | null => (editingListing ? null : locationProblem(wLoc));

  const validateStep2 = (): boolean => {
    const errors: Step2Errors = {};
    const parsedRate = Number(wNightlyRateInput);
    if (!wTitle.trim()) {
      errors.title = 'Please enter a listing title.';
    }
    if (!wNightlyRateInput.trim() || !Number.isFinite(parsedRate) || parsedRate < 10) {
      errors.nightlyRate = `Enter a nightly price of at least ${getCurrencyOption(wPriceCurrency).symbol}10.`;
    }
    if (!wDescription.trim()) {
      errors.description = 'Please add a short description of your home.';
    }

    setStep2Errors(errors);

    if (Object.keys(errors).length > 0) {
      const firstRef = errors.title
        ? titleInputRef
        : errors.nightlyRate
          ? nightlyInputRef
          : descriptionInputRef;
      requestAnimationFrame(() => {
        firstRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        firstRef.current?.focus();
      });
      return false;
    }

    return true;
  };

  const handleSetListingStatus = async (item: ListingView, nextStatus: 'Active' | 'Archived') => {
    if (togglingHash) return;
    setTogglingHash(item.listing_hash);
    try {
      await adapter.updateListing({
        original_listing_hash: item.listing_hash,
        previous_listing_hash: item.record.signed_action.hashed.hash,
        title: item.listing.title,
        description: item.listing.description,
        max_guests: item.listing.max_guests,
        status: nextStatus,
        extras: item.listing.extras,
      });
      if (nextStatus === 'Active') {
        setReplacedListings(clearListingReplaced(adapter.myAgent ?? '', item.listing_hash));
      }
      await onRefresh();
      setHideTarget(null);
      setRestoreReplacedTarget(null);
      onToast(
        nextStatus === 'Archived'
          ? `"${item.listing.title}" is now hidden from guests.`
          : `"${item.listing.title}" is now live on HoloHomes.`,
      );
    } catch (err) {
      setHideTarget(null);
      setRestoreReplacedTarget(null);
      onToast(err instanceof Error ? err.message : 'Failed to update property visibility', true);
    } finally {
      setTogglingHash(null);
    }
  };

  const handleToggleStatus = (item: ListingView) => {
    if (togglingHash) return;
    if (item.listing.status === 'Active') {
      setHideTarget(item);
      return;
    }
    const replacedInfo = replacedListings[item.listing_hash];
    if (replacedInfo) {
      setRestoreReplacedTarget({ item, info: replacedInfo });
      return;
    }
    void handleSetListingStatus(item, 'Active');
  };

  const handleOverviewNavigate = (dest: OverviewDestination) => {
    if (dest.tab === 'listings') {
      setActiveTab('listings');
      setPropertyFilter(dest.propertyFilter);
      return;
    }
    setActiveTab('requests');
    setBookingListingFilter(null);
    setBookingFilter(dest.bookingFilter);
  };

  const handleCompletenessNavigate = (item: ListingView, target: CompletenessTarget) => {
    switch (target) {
      case 'edit-location':
        openEditWizard(item, 1);
        break;
      case 'edit-details':
        openEditWizard(item, 2);
        break;
      case 'edit-photos':
        openEditWizard(item, 3);
        break;
      case 'pricing':
        setOffersFor(item);
        break;
      case 'availability':
        setSelectedCalListing(item.listing_hash);
        setActiveTab('calendar');
        break;
      case 'private-arrival':
        setPrivateDetailsFor(item);
        break;
    }
  };

  const handleDecideBooking = async (booking: BookingView, decision: 'Accepted' | 'Declined') => {
    if (decidingHash) return;
    setDecidingHash(booking.request_hash);
    try {
      await adapter.respondToBooking({
        request_hash: booking.request_hash,
        decision,
        note:
          responseNotes[booking.request_hash]?.trim() ||
          (decision === 'Accepted'
            ? 'Confirmed — looking forward to hosting you!'
            : 'Unfortunately those dates are unavailable.'),
      });
      await onRefresh();
      onToast(`Booking request ${decision.toLowerCase()}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update booking request', true);
    } finally {
      setDecidingHash(null);
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = Math.max(0, 10 - wPhotos.length);
    const chosen = Array.from(files).slice(0, remaining);
    const added: UploadedDraftPhoto[] = [];

    for (const file of chosen) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const stored = await adapter.storePhoto(file);
        added.push({
          id: `${stored.contentHash}-${Date.now()}-${Math.random()}`,
          storageUrl: stored.storageUrl,
          contentHash: stored.contentHash,
          caption: file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' '),
          isCover: wPhotos.length === 0 && added.length === 0,
        });
      } catch {
        onToast(`Could not add ${file.name}.`, true);
      }
    }

    if (added.length > 0) {
      setWPhotos((prev) => [...prev, ...added]);
      onToast(`Added ${added.length} ${added.length === 1 ? 'photo' : 'photos'}.`);
    }
  };

  const handleAddSamplePhoto = (sample: { url: string; caption: string }) => {
    if (wPhotos.length >= 10) return;
    setWPhotos((prev) => [
      ...prev,
      {
        id: `sample-${Date.now()}-${Math.random()}`,
        storageUrl: sample.url,
        contentHash: `stock_${sample.url.slice(-16)}`,
        caption: sample.caption,
        isCover: prev.length === 0,
      },
    ]);
  };

  const handleSaveCustomDayPrice = async (iso: string, nextValue: number | null) => {
    if (!activeCalListingView || !activeCalListingView.listing.extras) return;
    const existing = activeCalListingView.listing.extras;
    const nextCustom = { ...(existing.custom_day_prices ?? {}) };
    if (nextValue === null || !Number.isFinite(nextValue) || nextValue <= 0) {
      delete nextCustom[iso];
    } else {
      nextCustom[iso] = toCents(nextValue);
    }
    const check = checkPricingConfig({
      currency: existing.price_currency ?? 'GBP',
      nightly_price: existing.nightly_price ?? 0,
      cleaning_fee: existing.cleaning_fee,
      weekend_multiplier: existing.weekend_multiplier,
      custom_day_prices: nextCustom,
      discounts: existing.discounts,
    });
    if (check.errors.length) {
      onToast(check.errors.join(' '), true);
      return;
    }
    try {
      await adapter.updateListing({
        original_listing_hash: activeCalListingView.listing_hash,
        previous_listing_hash: activeCalListingView.record.signed_action.hashed.hash,
        title: activeCalListingView.listing.title,
        description: activeCalListingView.listing.description,
        max_guests: activeCalListingView.listing.max_guests,
        status: activeCalListingView.listing.status,
        extras: {
          ...existing,
          custom_day_prices: nextCustom,
        },
      });
      await onRefresh();
      setEditingPriceIso(null);
      onToast(
        nextValue === null
          ? `Reset ${iso} back to standard rate.`
          : `Set custom nightly rate ${formatMoney(toCents(nextValue), calCurrency, calCurrency)} for ${iso}.`,
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update day price', true);
    }
  };

  const handlePublishListing = async () => {
    const locProblem = newListingLocationProblem();
    if (locProblem) {
      setLocationStepError(locProblem);
      setWizardStep(1);
      onToast(locProblem, true);
      return;
    }
    if (!editingListing && !wLocationAck) {
      onToast('Confirm the location of your home before publishing.', true);
      setWizardStep(3);
      return;
    }
    if (!validateStep2()) {
      setWizardStep(2);
      return;
    }
    // Prices are kept to the cent: 89.99 stays 89.99.
    const parsedRate = toCents(Number(wNightlyRateInput));
    const wizardCheck = checkPricingConfig({
      currency: wPriceCurrency,
      nightly_price: parsedRate,
      cleaning_fee: wCleaningFee,
      weekend_multiplier: wWeekendPct > 0 ? Number((1 + wWeekendPct / 100).toFixed(2)) : 1,
      custom_day_prices: editingListing?.listing.extras?.custom_day_prices,
      discounts: {
        weekly_percent: wWeeklyPct > 0 ? wWeeklyPct : undefined,
        monthly_percent: wMonthlyPct > 0 ? wMonthlyPct : undefined,
      },
    });
    if (wizardCheck.errors.length) {
      onToast(wizardCheck.errors.join(' '), true);
      return;
    }
    setPublishing(true);
    try {
      const parsedHf = Number(wNightlyHf);
      const existingSpecial = editingListing?.listing.extras?.discounts?.special_offer;
      const discounts: ListingDiscounts = {
        weekly_percent: wWeeklyPct > 0 ? wWeeklyPct : undefined,
        monthly_percent: wMonthlyPct > 0 ? wMonthlyPct : undefined,
        special_offer:
          wOfferPercent > 0 && wOfferLabel.trim()
            ? {
                label: wOfferLabel.trim(),
                percent: Math.min(60, wOfferPercent),
                valid_from: existingSpecial?.valid_from,
                valid_to: existingSpecial?.valid_to,
              }
            : undefined,
      };

      const publicNeighborhood = editingListing
        ? wLoc.label
        : formatPublicAreaLabel(wLoc.address, wLoc.label, wResolution, wLoc.placeType) || wLoc.label;

      const nextExtras = {
        ...(editingListing?.listing.extras ?? {}),
        price_currency: wPriceCurrency,
        nightly_price: parsedRate,
        cleaning_fee: wCleaningFee,
        category: wCategory,
        property_type: wPropertyType,
        bedrooms: wBedrooms,
        bathrooms: wBathrooms,
        amenities: wAmenities,
        cancellation_policy: wPolicy,
        host_name: editingListing?.listing.extras?.host_name ?? 'You',
        // Coarse area label resolved for the pin and selected public resolution.
        neighborhood: publicNeighborhood,
        accepts_holofuel: wAcceptsHf,
        nightly_price_hf:
          wAcceptsHf && Number.isFinite(parsedHf) && parsedHf > 0 ? Math.round(parsedHf) : undefined,
        weekend_multiplier: wWeekendPct > 0 ? Number((1 + wWeekendPct / 100).toFixed(2)) : 1,
        discounts,
      };

      if (editingListing) {
        await adapter.updateListing({
          original_listing_hash: editingListing.listing_hash,
          previous_listing_hash: editingListing.record.signed_action.hashed.hash,
          title: wTitle.trim(),
          description: wDescription.trim(),
          max_guests: wMaxGuests,
          status: editingListing.listing.status,
          extras: nextExtras,
        });

        const existingCount = wPhotos.filter((p) => p.isExisting).length;
        const newlyAdded = wPhotos.filter((p) => !p.isExisting);
        for (let i = 0; i < newlyAdded.length; i++) {
          const p = newlyAdded[i];
          await adapter.addListingPhoto({
            listing_hash: editingListing.listing_hash,
            storage_url: p.storageUrl,
            content_hash: p.contentHash,
            caption: p.caption,
            sort_order: existingCount + i,
            is_cover: p.isCover,
          });
        }

        await onRefresh();
        setWizardOpen(false);
        resetWizard();
        setActiveTab('listings');
        onToast('Listing updated.');
      } else {
        const record = await adapter.createListing({
          title: wTitle.trim(),
          description: wDescription.trim(),
          // The exact pin: the zome keeps it in a private entry and publishes only its area.
          location: wLoc.point!,
          public_area_resolution: wResolution,
          private_details: {
            ...wPrivateDetails,
            locality: wPrivateDetails.locality.trim() || wLoc.address?.city || '',
            country: wPrivateDetails.country.trim() || wLoc.address?.country || '',
          },
          max_guests: wMaxGuests,
          extras: nextExtras,
        });

        const listingHash = record.signed_action.hashed.hash;
        const photosToSave =
          wPhotos.length > 0
            ? wPhotos
            : [
                {
                  id: 'default-cover',
                  storageUrl: SAMPLE_STOCK_PHOTOS[0].url,
                  contentHash: 'stock_default_cover',
                  caption: wTitle.trim(),
                  isCover: true,
                },
              ];

        for (let i = 0; i < photosToSave.length; i++) {
          const p = photosToSave[i];
          await adapter.addListingPhoto({
            listing_hash: listingHash,
            storage_url: p.storageUrl,
            content_hash: p.contentHash,
            caption: p.caption,
            sort_order: i,
            is_cover: p.isCover || i === 0,
          });
        }

        let archivedOld = false;
        if (replacing && archiveReplaced) {
          try {
            const latest = myListings.find((l) => l.listing_hash === replacing.listing_hash) ?? replacing;
            await adapter.updateListing({
              original_listing_hash: latest.listing_hash,
              previous_listing_hash: latest.record.signed_action.hashed.hash,
              title: latest.listing.title,
              description: latest.listing.description,
              max_guests: latest.listing.max_guests,
              status: 'Archived',
              extras: latest.listing.extras,
            });
            setReplacedListings(
              markListingReplaced(adapter.myAgent ?? '', latest.listing_hash, {
                replacedByHash: listingHash,
                replacedByTitle: wTitle.trim(),
                archivedAt: Date.now(),
              }),
            );
            archivedOld = true;
          } catch (err) {
            onToast(
              `The new listing is published, but the old one could not be archived: ${err instanceof Error ? err.message : String(err)}`,
              true,
            );
          }
        }

        await onRefresh();
        setWizardOpen(false);
        resetWizard();
        setActiveTab('listings');
        onToast(
          replacing
            ? archivedOld
              ? 'Replacement listing published at the new location; the old listing is archived.'
              : 'Replacement listing published at the new location.'
            : 'Listing published.',
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save listing', true);
    } finally {
      setPublishing(false);
    }
  };

  const todayIso = useMemo(() => relativeIsoDate(0), []);
  const monthTitle = new Date(Date.UTC(calMonth.year, calMonth.month, 1)).toLocaleDateString(
    'en-GB',
    { month: 'long', year: 'numeric', timeZone: 'UTC' },
  );
  const monthCells = buildMonthGrid(calMonth.year, calMonth.month);
  const activeBookingBusy = bookingBusyByHash[activeCalHash] ?? [];
  // The bookings behind those busy ranges, labelled by where each stands (awaiting payment,
  // confirmed, settling, disputed...). Cancelled and expired ones no longer hold dates.
  const heldCalBookings = incomingRequests
    .filter((r) => r.request.listing_hash === activeCalHash && lifecycleOf(r).holds_dates)
    .sort((a, b) => a.request.check_in - b.request.check_in);
  const activeHostBlocked = hostBlockedByHash[activeCalHash] ?? [];

  const dragRangeIso = useMemo(() => {
    if (!dragState) return null;
    const min = dragState.startIso <= dragState.currentIso ? dragState.startIso : dragState.currentIso;
    const max = dragState.startIso <= dragState.currentIso ? dragState.currentIso : dragState.startIso;
    return { min, max, mode: dragState.mode };
  }, [dragState]);

  useEffect(() => {
    if (!dragState) return;

    const handlePointerUp = async () => {
      const current = dragStateRef.current;
      setDragState(null);
      if (!current || !activeCalHash) return;

      const minIso = current.startIso <= current.currentIso ? current.startIso : current.currentIso;
      const maxIso = current.startIso <= current.currentIso ? current.currentIso : current.startIso;
      const range: BusyRange = {
        check_in: isoDateToUnixUs(minIso),
        check_out: isoDateToUnixUs(maxIso) + US_PER_DAY,
      };

      try {
        if (current.mode === 'block') {
          await adapter.blockHostDateRange(activeCalHash, range);
          await onRefresh();
          onToast(`Blocked ${formatRangeShort(range.check_in, range.check_out)} on your calendar.`);
        } else {
          await adapter.unblockHostDateRange(activeCalHash, range);
          await onRefresh();
          onToast(`Unblocked ${formatRangeShort(range.check_in, range.check_out)} on your calendar.`);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to update calendar dates', true);
      }
    };

    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [dragState !== null, activeCalHash, adapter, onRefresh, onToast]);

  const startDayDrag = (iso: string) => {
    if (iso < todayIso) return;
    if (isDayBusy(iso, activeBookingBusy)) {
      onToast('Confirmed guest bookings cannot be unblocked manually.', true);
      return;
    }
    const alreadyBlocked = isDayBusy(iso, activeHostBlocked);
    setDragState({
      mode: alreadyBlocked ? 'unblock' : 'block',
      startIso: iso,
      currentIso: iso,
    });
  };

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-8 pb-24 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E8E2D9] pb-5">
        <div>
          <h1 className="font-editorial text-2xl font-semibold text-[#231D1A] sm:text-3xl">
            Host Dashboard
          </h1>
          <p className="mt-1 text-sm text-[#6B625C]">
            Manage your homes, respond to stay requests, and update availability and pricing.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            resetWizard();
            setWizardOpen(true);
          }}
          className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>List your home</span>
        </button>
      </div>

      {/* Host Dashboard Activity Overview */}
      <HostOverviewBar
        metrics={overviewMetrics}
        activeTab={activeTab}
        propertyFilter={propertyFilter}
        bookingFilter={bookingFilter}
        onNavigate={handleOverviewNavigate}
      />

      {/* Host Workspace Tabs — single clean row on mobile and desktop */}
      <div
        role="tablist"
        aria-label="Host dashboard sections"
        data-testid="host-tabs"
        className="mt-6 grid w-full grid-cols-3 gap-1 rounded-xl border border-[#E8E2D9] bg-[#F4EDE4] p-1 sm:inline-flex sm:w-auto"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'listings'}
          onClick={() => setActiveTab('listings')}
          className={`flex items-center justify-center rounded-lg px-2 py-2 text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer tabular-nums sm:px-4 sm:text-xs ${
            activeTab === 'listings'
              ? 'bg-white text-[#231D1A] shadow-xs'
              : 'text-[#6B625C] hover:text-[#231D1A]'
          }`}
        >
          Listings ({myListings.length})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'requests'}
          onClick={() => setActiveTab('requests')}
          className={`flex items-center justify-center gap-1 rounded-lg px-2 py-2 text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer tabular-nums sm:gap-1.5 sm:px-4 sm:text-xs ${
            activeTab === 'requests'
              ? 'bg-white text-[#231D1A] shadow-xs'
              : 'text-[#6B625C] hover:text-[#231D1A]'
          }`}
        >
          <Inbox className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
          <span>Requests ({overviewMetrics.pendingRequests})</span>
          {(() => {
            const unreadHostMsgs = incomingRequests.reduce(
              (sum, r) => sum + (unreadMessagesByThread[r.request_hash] ?? 0),
              0,
            );
            const unseenCancels = unseenCancelledHashes ? unseenCancelledHashes.size : 0;
            const alertCount = unreadHostMsgs + unseenCancels;
            if (alertCount <= 0) return null;
            return (
              <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#C83E37] px-1 text-[10px] font-bold text-white">
                {alertCount}
              </span>
            );
          })()}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'calendar'}
          onClick={() => setActiveTab('calendar')}
          className={`flex items-center justify-center gap-1 rounded-lg px-2 py-2 text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer sm:gap-1.5 sm:px-4 sm:text-xs ${
            activeTab === 'calendar'
              ? 'bg-white text-[#231D1A] shadow-xs'
              : 'text-[#6B625C] hover:text-[#231D1A]'
          }`}
        >
          <Calendar className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
          <span>Calendar</span>
        </button>
      </div>

      {/* TAB 1: Listings */}
      {activeTab === 'listings' && (
        <div className="mt-5 space-y-4">
          {/* Filters, counts & search */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div
              role="group"
              aria-label="Filter hosted properties"
              data-testid="host-property-filters"
              className="flex flex-wrap items-center gap-1.5"
            >
              {(
                [
                  { id: 'all', label: 'All properties', count: overviewMetrics.totalProperties },
                  { id: 'live', label: 'Live', count: overviewMetrics.liveProperties },
                  { id: 'hidden', label: 'Hidden', count: overviewMetrics.hiddenProperties },
                ] as const
              ).map((pill) => {
                const selected = propertyFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    data-testid={`filter-${pill.id}`}
                    aria-pressed={selected}
                    onClick={() => setPropertyFilter(pill.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                      selected
                        ? 'border-[#2B2320] bg-[#2B2320] text-white'
                        : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                        selected ? 'bg-white/20 text-white' : 'bg-[#F4EDE4] text-[#6B625C]'
                      }`}
                    >
                      {pill.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#6B625C]"
                aria-hidden="true"
              />
              <input
                type="search"
                data-testid="host-property-search"
                value={propertySearch}
                onChange={(e) => setPropertySearch(e.target.value)}
                placeholder="Search by title or area…"
                aria-label="Search properties by title or public area"
                className="w-full rounded-xl border border-[#E8E2D9] bg-white py-2 pr-8 pl-9 text-xs text-[#231D1A] placeholder:text-[#9A9387] focus:border-[#B86B21] focus:outline-none [&::-webkit-search-cancel-button]:hidden"
              />
              {propertySearch && (
                <button
                  type="button"
                  aria-label="Clear property search"
                  onClick={() => setPropertySearch('')}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Clickable notice when host has hidden properties */}
          {hiddenPropertiesNotice && propertyFilter !== 'hidden' && (
            <button
              type="button"
              data-testid="hidden-properties-notice"
              onClick={() => setPropertyFilter('hidden')}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#F59E0B]/60 bg-[#FFFBEB] px-4 py-2.5 text-left text-xs text-[#92400E] hover:bg-[#FEF3C7] cursor-pointer"
            >
              <span className="flex items-center gap-2 font-medium">
                <EyeOff className="h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                <span>{hiddenPropertiesNotice}</span>
              </span>
              <span className="shrink-0 font-semibold underline underline-offset-2">
                View hidden
              </span>
            </button>
          )}

          {/* Empty states */}
          {myListings.length === 0 ? (
            <div
              data-testid="host-listings-empty"
              className="rounded-2xl border border-[#E8E2D9] bg-white p-8 text-center"
            >
              <p className="font-editorial text-lg font-semibold text-[#231D1A]">
                No properties listed yet
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#6B625C]">
                Add your home to set your public privacy area, pricing, availability, and private
                check-in details.
              </p>
              <button
                type="button"
                onClick={() => {
                  resetWizard();
                  setWizardOpen(true);
                }}
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>List your home</span>
              </button>
            </div>
          ) : filteredListings.length === 0 ? (
            <div
              data-testid="host-listings-filtered-empty"
              className="rounded-2xl border border-[#E8E2D9] bg-white p-8 text-center"
            >
              <p className="font-editorial text-base font-semibold text-[#231D1A]">
                {propertySearch.trim()
                  ? `No properties match “${propertySearch.trim()}”`
                  : propertyFilter === 'hidden'
                    ? 'No hidden properties'
                    : 'No live properties'}
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#6B625C]">
                {propertySearch.trim()
                  ? 'Try another title or public neighbourhood, or reset your filter.'
                  : propertyFilter === 'hidden'
                    ? 'All of your properties are currently visible to guests on HoloHomes.'
                    : 'Turn a property toggle ON to make it discoverable to guests.'}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {propertySearch.trim() && (
                  <button
                    type="button"
                    onClick={() => setPropertySearch('')}
                    className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                  >
                    Clear search
                  </button>
                )}
                {propertyFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setPropertyFilter('all')}
                    className="rounded-xl bg-[#2B2320] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
                  >
                    Show all properties
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {filteredListings.map((item) => {
                const photos = photosByHash[item.listing_hash] ?? [];
                const cover = photos[0];
                const isArchived = item.listing.status === 'Archived';
                const isLive = !isArchived;
                const replacedMeta = replacedListings[item.listing_hash];
                const listingBookings = incomingRequests.filter(
                  (r) => r.request.listing_hash === item.listing_hash,
                );
                const busyCount = (busyRangesByHash[item.listing_hash] ?? []).length;
                const bedrooms = item.listing.extras?.bedrooms ?? 1;
                const neighborhood = item.listing.extras?.neighborhood;
                const previewTarget = onPreviewListing ?? onOpenListing;
                const pricingSummary = (() => {
                  const d = draftFromExtras(item.listing.extras);
                  const paused = loadPausedOffers(adapter.myAgent ?? 'me', item.listing_hash);
                  const kinds = (['weekly', 'monthly', 'special'] as const).map((k) =>
                    offerStatus(d, paused, k, todayIso),
                  );
                  const active = kinds.filter((k) => k === 'active' || k === 'scheduled').length;
                  const pausedCount = kinds.filter((k) => k === 'paused').length;
                  const custom = Object.keys(d.custom_day_prices).length;
                  return [
                    `${active} ${active === 1 ? 'offer' : 'offers'} live`,
                    pausedCount ? `${pausedCount} paused` : null,
                    custom ? `${custom} custom ${custom === 1 ? 'date' : 'dates'}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                })();

                const completenessReport = evaluatePropertyCompleteness({
                  listing: item.listing,
                  photos,
                  busyRanges: busyRangesByHash[item.listing_hash] ?? [],
                  hostBlockedRanges: hostBlockedByHash[item.listing_hash] ?? [],
                  privateSummary: privateSummaryByHash[item.listing_hash],
                });

                return (
                  <article
                    key={item.listing_hash}
                    data-testid={`host-property-card-${item.listing_hash}`}
                    data-listing-status={item.listing.status}
                    className={`flex flex-col rounded-2xl border transition-colors ${
                      isArchived
                        ? 'border-[#F59E0B]/70 bg-[#FFFBEB] shadow-xs'
                        : 'border-[#E8E2D9] bg-white shadow-[0_2px_8px_rgba(35,29,26,0.03)]'
                    }`}
                  >
                    {/* Cover photo with top-corner visibility badge when hidden */}
                    <div className="relative aspect-[16/9] overflow-hidden rounded-t-2xl bg-[#EFECE5]">
                      <PhotoImg
                        storageUrl={cover?.storage_url ?? ''}
                        alt={item.listing.title}
                        className="h-full w-full object-cover"
                      />
                      {isArchived && (
                        <div
                          data-testid={`hidden-photo-badge-${item.listing_hash}`}
                          className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full border border-[#F59E0B]/60 bg-[#FFFBEB]/95 px-3 py-1 text-xs font-semibold text-[#92400E] shadow-xs backdrop-blur-[2px]"
                        >
                          <EyeOff className="h-3.5 w-3.5 text-[#B45309]" aria-hidden="true" />
                          <span>Hidden from guests</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col p-5">
                      {/* Prominent accessible visibility toggle row */}
                      <div className="border-b border-[#E8E2D9]/80 pb-3">
                        <PropertyVisibilityToggle
                          listingHash={item.listing_hash}
                          title={item.listing.title}
                          isLive={isLive}
                          busy={togglingHash === item.listing_hash}
                          onToggle={() => handleToggleStatus(item)}
                        />
                      </div>

                      <div className="mt-3 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
                            <button
                              type="button"
                              onClick={() => previewTarget(item.listing_hash)}
                              className="text-left transition-colors hover:text-[#B86B21] cursor-pointer"
                            >
                              {item.listing.title}
                            </button>
                          </h2>
                        </div>
                        <span className="shrink-0 text-sm font-bold text-[#231D1A] tabular-nums">
                          {formatMoney(
                            item.listing.extras?.nightly_price ?? 110,
                            item.listing.extras?.price_currency ?? 'GBP',
                            item.listing.extras?.price_currency ?? 'GBP',
                          )}
                          /nt
                        </span>
                      </div>

                      <p className="mt-1 text-xs text-[#6B625C] tabular-nums">
                        {neighborhood ? `${neighborhood} · ` : ''}
                        {bedrooms} {bedrooms === 1 ? 'bedroom' : 'bedrooms'} · Up to{' '}
                        {item.listing.max_guests} guests · {busyCount} confirmed{' '}
                        {busyCount === 1 ? 'stay' : 'stays'}
                      </p>

                      {/* Prominent Hidden Callout Banner & One-Click Restore */}
                      {isArchived && (
                        <div
                          data-testid={`hidden-property-banner-${item.listing_hash}`}
                          className="mt-3 rounded-xl border border-[#F59E0B]/60 bg-[#FEF3C7]/75 p-3 text-xs text-[#78350F]"
                        >
                          <div className="flex items-start gap-2">
                            <EyeOff
                              className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
                              aria-hidden="true"
                            />
                            <div className="min-w-0 space-y-1">
                              <p className="font-medium leading-snug text-[#78350F]">
                                This property is currently hidden from the marketplace. Guests
                                cannot discover or book it.
                              </p>
                              {replacedMeta && (
                                <p className="text-[11px] text-[#92400E]">
                                  Archived when replaced by{' '}
                                  <strong className="font-semibold">
                                    “{replacedMeta.replacedByTitle}”
                                  </strong>
                                  .
                                </p>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={togglingHash === item.listing_hash}
                            data-testid={`show-property-again-${item.listing_hash}`}
                            onClick={() => handleToggleStatus(item)}
                            className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-[#1F6E4A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#18583B] disabled:opacity-60 cursor-pointer"
                          >
                            <span>Show property again</span>
                          </button>
                        </div>
                      )}

                      <PropertyCardActions
                        listingHash={item.listing_hash}
                        listingTitle={item.listing.title}
                        pricingSummary={pricingSummary}
                        reservationCount={listingBookings.length}
                        onEditProperty={() => openEditWizard(item)}
                        onManagePricing={() => setOffersFor(item)}
                        onCheckInArrival={() => setPrivateDetailsFor(item)}
                        onPreviewAsGuest={() => previewTarget(item.listing_hash)}
                        onManageAvailability={() => {
                          setSelectedCalListing(item.listing_hash);
                          setActiveTab('calendar');
                        }}
                        onViewReservations={() => {
                          setBookingListingFilter(item.listing_hash);
                          setBookingFilter('all');
                          setActiveTab('requests');
                        }}
                        onReplaceLocation={() => startReplacement(item)}
                      />

                      <PropertyCompletenessPanel
                        listingHash={item.listing_hash}
                        report={completenessReport}
                        onNavigate={(target) => handleCompletenessNavigate(item, target)}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Incoming Requests Inbox */}
      {activeTab === 'requests' && (
        <div className="mt-6 space-y-6">
          {(() => {
            const filterLabel = hostBookingFilterLabel(
              bookingFilter,
              bookingListingFilter ? listingsMap[bookingListingFilter]?.listing.title : null,
              bookingListingFilter,
            );
            if (!filterLabel) return null;
            return (
              <div
                data-testid="host-booking-filter-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#B86B21]/40 bg-[#F4EDE4]/70 px-4 py-2.5 text-xs text-[#231D1A]"
              >
                <span className="font-semibold">Showing: {filterLabel}</span>
                <button
                  type="button"
                  data-testid="clear-booking-filter-btn"
                  onClick={() => {
                    setBookingFilter('all');
                    setBookingListingFilter(null);
                  }}
                  className="font-semibold text-[#B86B21] underline underline-offset-2 hover:text-[#9A5718] cursor-pointer"
                >
                  Show all bookings
                </button>
              </div>
            );
          })()}

          {(bookingFilter === 'all' || bookingFilter === 'pending') && (
          <section>
            <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
              Pending Requests ({pendingRequests.length})
            </h2>

            {pendingRequests.length === 0 ? (
              <p className="mt-3 rounded-2xl border border-[#E8E2D9] bg-white p-6 text-sm text-[#6B625C]">
                All caught up — no pending stay requests right now.
              </p>
            ) : (
              <div className="mt-3 space-y-4">
                {pendingRequests.map((req) => {
                  const listingView = listingsMap[req.request.listing_hash];
                  const existingBusy = busyRangesByHash[req.request.listing_hash] ?? [];
                  const hasConflict = hasBusyConflict(
                    req.request.check_in,
                    req.request.check_out,
                    existingBusy,
                  );

                  return (
                    <article
                      key={req.request_hash}
                      className="rounded-2xl border border-[#E8E2D9] bg-white p-5 shadow-[0_2px_8px_rgba(35,29,26,0.04)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="text-xs text-[#6B625C]">
                            Request from{' '}
                            <span className="font-mono font-medium text-[#231D1A]">
                              {shortKey(req.request_record.signed_action.hashed.content.author)}
                            </span>
                          </div>
                          <h3 className="mt-1 font-editorial text-lg font-semibold text-[#231D1A]">
                            {listingView?.listing.title ?? 'Your Listing'}
                          </h3>
                          <p className="mt-1 text-xs font-medium text-[#231D1A] tabular-nums">
                            {formatUnixUsDate(req.request.check_in)} →{' '}
                            {formatUnixUsDate(req.request.check_out)} ({req.request.guests}{' '}
                            {req.request.guests === 1 ? 'guest' : 'guests'})
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <LifecycleBadge lifecycle={lifecycleOf(req)} viewer="host" showPayment={false} />
                          <button
                            type="button"
                            onClick={() => setMessageBooking(req)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                          >
                            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              Messages
                              {(unreadMessagesByThread[req.request_hash] ?? 0) > 0
                                ? ` (${unreadMessagesByThread[req.request_hash]})`
                                : ''}
                            </span>
                            {(unreadMessagesByThread[req.request_hash] ?? 0) > 0 && (
                              <span className="h-2 w-2 rounded-full bg-[#C83E37]" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>

                      {req.request.message && (
                        <p className="mt-3 rounded-xl bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A]">
                          “{req.request.message}”
                        </p>
                      )}

                      {hasConflict && (
                        <div
                          role="alert"
                          className="mt-3 flex items-start gap-2.5 rounded-xl border border-[#C83E37]/30 bg-[#FDF2F1] px-3.5 py-2.5 text-xs font-medium text-[#C83E37]"
                        >
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>
                            Date conflict detected: these dates overlap an already accepted stay on
                            this listing. Accepting is blocked to prevent double bookings.
                          </span>
                        </div>
                      )}

                      <HostBookingSharingPanel
                        adapter={adapter}
                        requestHash={req.request_hash}
                        onConfigurePrivateDetails={
                          listingView ? () => setPrivateDetailsFor(listingView) : undefined
                        }
                        onToast={onToast}
                      />

                      <div className="mt-4 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5">
                        <label
                          htmlFor={`decision-note-${req.request_hash}`}
                          className="block text-[11px] font-semibold text-[#6B625C]"
                        >
                          Note with booking decision (optional)
                        </label>
                        <div className="mt-1.5 flex flex-col gap-2.5 sm:flex-row sm:items-center">
                          <input
                            id={`decision-note-${req.request_hash}`}
                            type="text"
                            value={responseNotes[req.request_hash] ?? ''}
                            onChange={(e) =>
                              setResponseNotes((prev) => ({
                                ...prev,
                                [req.request_hash]: e.target.value,
                              }))
                            }
                            placeholder="Optional note sent when you Accept or Decline this request (use Messages to chat)…"
                            className="flex-1 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                          />

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={hasConflict || decidingHash === req.request_hash}
                              onClick={() => handleDecideBooking(req, 'Accepted')}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1F6E4A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#18583B] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Accept</span>
                            </button>
                            <AcceptWithEscrowButton
                              requestHash={req.request_hash}
                              disabled={hasConflict || decidingHash === req.request_hash}
                              onBusyChange={(b) => setDecidingHash(b ? req.request_hash : null)}
                              onDone={async () => {
                                await onRefresh();
                                onToast('Booking accepted. The guest can now pay into the HHT escrow.');
                              }}
                              onError={(message) => onToast(message, true)}
                            />
                            <button
                              type="button"
                              disabled={decidingHash === req.request_hash}
                              onClick={() => handleDecideBooking(req, 'Declined')}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-[#C83E37]/30 bg-white px-4 py-2 text-xs font-semibold text-[#C83E37] hover:bg-[#FDF2F1] disabled:opacity-45 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Decline</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
          )}

          {bookingFilter !== 'pending' && decidedRequests.length > 0 && (
            <section className="border-t border-[#E8E2D9] pt-6">
              <h2 className="font-editorial text-base font-semibold text-[#231D1A]">
                Bookings ({decidedRequests.length})
              </h2>
              {decidedGroups.map(({ group, items }) => (
              <div key={group} className="mt-3">
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#6B625C]">
                {group === 'Active' ? 'Active & upcoming' : group === 'Past' ? 'Past stays' : 'Cancelled & expired'} ({items.length})
              </h3>
              <div className="divide-y divide-[#E8E2D9] rounded-2xl border border-[#E8E2D9] bg-white">
                {items.map((req) => {
                  const lc = lifecycleOf(req);
                  const isUnseenCancel =
                    req.response?.decision === 'Cancelled' &&
                    Boolean(unseenCancelledHashes?.has(req.request_hash));
                  const unreadCount = unreadMessagesByThread[req.request_hash] ?? 0;
                  return (
                    <div
                      key={req.request_hash}
                      className={`flex flex-col gap-2 px-5 py-3.5 text-xs ${
                        isUnseenCancel ? 'bg-[#FDF2F1]' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isUnseenCancel && (
                            <span className="inline-flex items-center rounded-full bg-[#C83E37] px-2 py-0.5 text-[10px] font-bold text-white">
                              New cancellation
                            </span>
                          )}
                          <span className="font-semibold text-[#231D1A]">
                            {listingsMap[req.request.listing_hash]?.listing.title ?? 'Listing'}
                          </span>
                          <span className="mx-1 text-[#D4CBC0]">·</span>
                          <span className="text-[#6B625C] tabular-nums">
                            {formatRangeShort(req.request.check_in, req.request.check_out)}
                          </span>
                          <span className="mx-1 text-[#D4CBC0]">·</span>
                          <span className="font-mono text-[#6B625C]">
                            {shortKey(req.request_record.signed_action.hashed.content.author)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <LifecycleBadge lifecycle={lc} viewer="host" />
                          <button
                            type="button"
                            onClick={() => setMessageBooking(req)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                          >
                            <MessageSquare className="h-3 w-3" aria-hidden="true" />
                            <span>
                              Messages{unreadCount > 0 ? ` (${unreadCount})` : ''}
                            </span>
                            {unreadCount > 0 && (
                              <span className="h-1.5 w-1.5 rounded-full bg-[#C83E37]" aria-hidden="true" />
                            )}
                          </button>
                          {/* Ordinary cancellation; a paid escrow booking is cancelled from its payment panel. */}
                          {lc.actions.can_cancel && (
                            <button
                              type="button"
                              data-testid="host-cancel-booking-btn"
                              onClick={() => setCancelTarget(req)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#C83E37]/30 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C83E37] hover:bg-[#FDF2F1] cursor-pointer"
                            >
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                              <span>Cancel booking</span>
                            </button>
                          )}
                          {isUnseenCancel && onDismissCancellation && (
                            <button
                              type="button"
                              onClick={() => onDismissCancellation(req.request_hash)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#C83E37]/40 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C83E37] hover:bg-[#FCE6E4] cursor-pointer"
                            >
                              <span>Dismiss</span>
                            </button>
                          )}
                        </div>
                      </div>
                      <p className="text-[11px] text-[#4A423D]">{statusExplanation(lc, 'host')}</p>
                      <HostBookingSharingPanel
                        adapter={adapter}
                        requestHash={req.request_hash}
                        onConfigurePrivateDetails={
                          listingsMap[req.request.listing_hash]
                            ? () => setPrivateDetailsFor(listingsMap[req.request.listing_hash])
                            : undefined
                        }
                        onToast={onToast}
                      />
                      {lc.escrow === 'Escrow' && (
                        <EscrowPanel
                          requestHash={req.request_hash}
                          viewer="host"
                          lifecycle={lc}
                          onChanged={onRefresh}
                          onCancel={lc.actions.can_escrow_cancel ? () => setCancelTarget(req) : undefined}
                        />
                      )}
                      {req.response?.decision === 'Cancelled' && req.response.note && (
                        <p className="rounded-lg bg-white/80 px-3 py-1.5 text-[11px] text-[#6B625C] border border-[#C83E37]/20">
                          <span className="font-semibold text-[#231D1A]">Cancellation reason: </span>
                          {req.response.note}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
              </div>
              ))}
            </section>
          )}
          {bookingFilter !== 'pending' && bookingFilter !== 'all' && decidedRequests.length === 0 && (
            <p className="rounded-2xl border border-[#E8E2D9] bg-white p-6 text-sm text-[#6B625C]">
              No bookings match this filter right now.
            </p>
          )}
        </div>
      )}

      {/* TAB 3: Availability & Calendar Sync */}
      {activeTab === 'calendar' && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_0.8fr]">
          {/* Monthly occupancy calendar with click-and-drag block/unblock */}
          <div className="rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
                  Availability & Nightly Pricing
                </h2>
                <p className="text-xs text-[#6B625C]">
                  {calMode === 'block'
                    ? 'Click or drag across open dates to block them, or drag over blocked dates to reopen.'
                    : `Click any open date to set or clear a custom nightly price (${calCurrency}).`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Calendar edit mode"
                  className="inline-flex rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-0.5 text-xs font-semibold"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCalMode('block');
                      setEditingPriceIso(null);
                    }}
                    className={`rounded-lg px-2.5 py-1.5 transition-colors cursor-pointer ${
                      calMode === 'block'
                        ? 'bg-[#2B2320] text-white'
                        : 'text-[#6B625C] hover:text-[#231D1A]'
                    }`}
                  >
                    Block / Unblock
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalMode('price')}
                    className={`rounded-lg px-2.5 py-1.5 transition-colors cursor-pointer ${
                      calMode === 'price'
                        ? 'bg-[#2B2320] text-white'
                        : 'text-[#6B625C] hover:text-[#231D1A]'
                    }`}
                  >
                    Custom Day Price
                  </button>
                </div>

                <select
                  aria-label="Select hosted listing for calendar"
                  value={activeCalHash}
                  onChange={(e) => setSelectedCalListing(e.target.value)}
                  className="max-w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs font-semibold text-[#231D1A] cursor-pointer"
                >
                  {myListings.map((l) => (
                    <option key={l.listing_hash} value={l.listing_hash}>
                      {l.listing.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Inline custom day price editor bar */}
            {calMode === 'price' && editingPriceIso && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveCustomDayPrice(editingPriceIso, Number(editingPriceValue));
                }}
                className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#C5E5D4] bg-[#E7F4ED]/80 p-3 text-xs"
              >
                <div className="font-semibold text-[#231D1A]">
                  Custom rate for <span className="font-mono">{editingPriceIso}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="number"
                    min={15}
                    max={2500}
                    required
                    value={editingPriceValue}
                    onChange={(e) => setEditingPriceValue(e.target.value)}
                    aria-label={`Custom nightly price in ${calCurrency}`}
                    className="w-24 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#231D1A] tabular-nums"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-[#1F6E4A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#18583B] cursor-pointer"
                  >
                    Save {getCurrencyOption(calCurrency).symbol}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveCustomDayPrice(editingPriceIso, null)}
                    className="rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
                  >
                    Reset default
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingPriceIso(null)}
                    aria-label="Cancel custom price"
                    className="p-1 text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </form>
            )}

            {/* Calendar legend */}
            <div className="mt-4 flex flex-wrap items-center gap-4 text-[11px] text-[#6B625C]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-xs border border-[#E8E2D9] bg-[#FAF9F6]" />
                Open
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-xs border border-[#B86B21]/45 bg-[#F4EDE4]" />
                Host blocked
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-xs border border-[#C5E5D4] bg-[#E7F4ED]" />
                Confirmed guest stay
              </span>
            </div>

            <div className="mt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() =>
                  setCalMonth((prev) =>
                    prev.month === 0
                      ? { year: prev.year - 1, month: 11 }
                      : { year: prev.year, month: prev.month - 1 },
                  )
                }
                aria-label="Previous calendar month"
                className="rounded-lg border border-[#E8E2D9] p-1.5 text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="text-sm font-semibold text-[#231D1A]">{monthTitle}</span>
              <button
                type="button"
                onClick={() =>
                  setCalMonth((prev) =>
                    prev.month === 11
                      ? { year: prev.year + 1, month: 0 }
                      : { year: prev.year, month: prev.month + 1 },
                  )
                }
                aria-label="Next calendar month"
                className="rounded-lg border border-[#E8E2D9] p-1.5 text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-7 gap-1 sm:gap-1.5 text-center text-xs font-medium text-[#6B625C]">
              {WEEKDAYS.map((d) => (
                <div key={d} className="py-1">
                  {d}
                </div>
              ))}
            </div>
            <div
              data-testid="host-availability-grid"
              className="mt-1 grid select-none grid-cols-7 gap-1 sm:gap-1.5 touch-none"
            >
              {monthCells.map((iso, idx) => {
                if (!iso) return <div key={`c-${idx}`} />;
                const isPast = iso < todayIso;
                const isGuestBooked = isDayBusy(iso, activeBookingBusy);
                const isHostBlocked = !isGuestBooked && isDayBusy(iso, activeHostBlocked);
                const isToday = iso === todayIso;
                const inDrag =
                  dragRangeIso !== null && iso >= dragRangeIso.min && iso <= dragRangeIso.max;

                const dayQuote =
                  !isPast && !isGuestBooked && !isHostBlocked && activeCalListingView
                    ? getNightlyDayQuote(iso, activeCalListingView.listing.extras)
                    : null;

                let cellStyle =
                  'border-[#F0EAE1] bg-[#FAF9F6] text-[#231D1A] hover:border-[#B86B21]/60 cursor-pointer';
                let subLabel: string | null = dayQuote
                  ? formatCalendarCellPrice(dayQuote, dayQuote.currency)
                  : null;

                if (isPast) {
                  cellStyle = 'border-transparent bg-[#FAF9F6]/60 text-[#D4CBC0] cursor-not-allowed';
                } else if (isGuestBooked) {
                  cellStyle = 'border-[#C5E5D4] bg-[#E7F4ED] font-semibold text-[#1F6E4A] cursor-not-allowed';
                  subLabel = 'Guest';
                } else if (inDrag && dragRangeIso?.mode === 'block') {
                  cellStyle = 'border-[#2B2320] bg-[#2B2320] font-semibold text-white cursor-grabbing';
                  subLabel = 'Block';
                } else if (inDrag && dragRangeIso?.mode === 'unblock') {
                  cellStyle = 'border-[#2B2320] bg-white font-semibold text-[#231D1A] cursor-grabbing';
                  subLabel = 'Open';
                } else if (isHostBlocked) {
                  cellStyle =
                    'border-[#B86B21]/45 bg-[#F4EDE4] font-semibold text-[#9A5718] hover:border-[#B86B21] cursor-pointer';
                  subLabel = 'Blocked';
                } else if (editingPriceIso === iso) {
                  cellStyle = 'border-[#1F6E4A] bg-[#E7F4ED] font-bold text-[#1F6E4A] cursor-pointer';
                } else if (dayQuote?.isCustom) {
                  cellStyle =
                    'border-[#B86B21]/40 bg-[#F4EDE4]/60 text-[#231D1A] hover:border-[#B86B21] cursor-pointer';
                } else if (isToday) {
                  cellStyle =
                    'border-[#2B2320] bg-[#FAF9F6] font-bold text-[#231D1A] hover:border-[#B86B21] cursor-pointer';
                }

                return (
                  <button
                    key={iso}
                    type="button"
                    disabled={isPast}
                    data-cal-day={iso}
                    data-day-state={
                      isGuestBooked ? 'guest' : isHostBlocked ? 'blocked' : 'open'
                    }
                    aria-label={`${iso} ${
                      isGuestBooked ? 'guest booking' : isHostBlocked ? 'host blocked' : 'open'
                    }`}
                    onPointerDown={(e) => {
                      if (isPast || isGuestBooked) return;
                      if (calMode === 'price') {
                        if (isHostBlocked) return;
                        e.preventDefault();
                        setEditingPriceIso(iso);
                        setEditingPriceValue(String(dayQuote?.basePrice ?? activeCalListingView?.listing.extras?.nightly_price ?? 110));
                        return;
                      }
                      e.preventDefault();
                      startDayDrag(iso);
                    }}
                    onPointerEnter={() => {
                      if (calMode === 'block' && dragStateRef.current && !isPast && !isGuestBooked) {
                        setDragState((prev) => (prev ? { ...prev, currentIso: iso } : null));
                      }
                    }}
                    className={`flex h-11 flex-col items-center justify-center rounded-xl border text-xs tabular-nums transition-colors ${cellStyle}`}
                  >
                    <span>{Number(iso.slice(8))}</span>
                    {subLabel && (
                      <span
                        className={`text-[9px] leading-none font-semibold ${
                          dayQuote?.isCustom && !isHostBlocked && !inDrag ? 'text-[#B86B21]' : ''
                        }`}
                      >
                        {subLabel}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 border-t border-[#E8E2D9] pt-4 sm:grid-cols-2">
              <div>
                <h3 className="text-xs font-semibold text-[#231D1A]">
                  Dates held by bookings ({heldCalBookings.length || activeBookingBusy.length})
                </h3>
                {heldCalBookings.length === 0 && activeBookingBusy.length === 0 ? (
                  <p className="mt-1 text-xs text-[#6B625C]">No accepted guest bookings hold dates yet.</p>
                ) : heldCalBookings.length > 0 ? (
                  <ul className="mt-2 space-y-1.5 text-xs text-[#6B625C] tabular-nums">
                    {heldCalBookings.map((b) => {
                      const badge = statusBadge(lifecycleOf(b), 'host');
                      return (
                        <li
                          key={b.request_hash}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5"
                          data-testid="calendar-held-booking"
                        >
                          <span>
                            {formatUnixUsDate(b.request.check_in)} → {formatUnixUsDate(b.request.check_out)}
                          </span>
                          <span className={`font-semibold ${TONE_TEXT[badge.tone]}`}>{badge.label}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs text-[#6B625C] tabular-nums">
                    {activeBookingBusy.map((range, i) => (
                      <li
                        key={i}
                        className="flex items-center justify-between rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5"
                      >
                        <span>
                          {formatUnixUsDate(range.check_in)} → {formatUnixUsDate(range.check_out)}
                        </span>
                        <span className="font-semibold">Held</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold text-[#231D1A]">
                  Host manual blocks ({activeHostBlocked.length})
                </h3>
                {activeHostBlocked.length === 0 ? (
                  <p className="mt-1 text-xs text-[#6B625C]">
                    Drag across any open dates above to block maintenance or personal dates.
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs text-[#6B625C] tabular-nums">
                    {activeHostBlocked.map((range, i) => (
                      <li
                        key={i}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#B86B21]/30 bg-[#F4EDE4] px-3 py-1.5 text-[#9A5718]"
                      >
                        <span>
                          {formatUnixUsDate(range.check_in)} → {formatUnixUsDate(range.check_out)}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await adapter.unblockHostDateRange(activeCalHash, range);
                            await onRefresh();
                            onToast('Unblocked manual host range.');
                          }}
                          className="font-semibold underline underline-offset-2 cursor-pointer"
                        >
                          Unblock
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>

          {/* Right column: Pricing, HoloFuel & Discounts + Two-way iCal Sync */}
          <div className="space-y-6">
            {activeCalListingView && (
              <div className="rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-3" data-testid="calendar-pricing-summary">
                <div>
                  <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">Pricing &amp; offers</h2>
                  <p className="mt-0.5 text-xs text-[#6B625C]">
                    Prices in {calCurrency}; guests pay in {settlementUnit(calCurrency)} test credits. Choose “Custom Day Price” above the calendar to price single dates by clicking them.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOffersFor(activeCalListingView)}
                  className="w-full rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                >
                  Manage pricing &amp; offers
                </button>
              </div>
            )}

            {/* Two-way iCal Sync Panel */}
            <div className="rounded-2xl border border-[#E8E2D9] bg-white p-5">
            <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
              Two-Way Calendar Sync
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6B625C]">
              Keep your availability in sync with Airbnb, Booking.com, or Apple Calendar using iCal links.
            </p>

            <div className="mt-5 space-y-4">
              <div>
                <span className="block text-xs font-semibold text-[#231D1A]">
                  Export HoloHomes calendar link
                </span>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={`webcal://holohomes.app/ical/${activeCalHash.slice(0, 14)}.ics`}
                    aria-label="Export calendar link"
                    className="flex-1 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 font-mono text-[11px] text-[#6B625C]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(
                        `webcal://holohomes.app/ical/${activeCalHash.slice(0, 14)}.ics`,
                      );
                      onToast('Copied calendar link.');
                    }}
                    aria-label="Copy export calendar link"
                    className="rounded-xl border border-[#E8E2D9] p-2 text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                  >
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="border-t border-[#E8E2D9] pt-4">
                <label className="block text-xs font-semibold text-[#231D1A]">
                  Import external `.ics` calendar URL
                  <input
                    type="url"
                    value={icalImportUrl}
                    onChange={(e) => setIcalImportUrl(e.target.value)}
                    placeholder="https://calendar.example.com/listing.ics"
                    className="mt-1.5 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    if (!icalImportUrl.trim()) {
                      onToast('Enter an .ics feed URL to connect your calendar.', true);
                      return;
                    }
                    onToast('External calendar link saved.');
                    setIcalImportUrl('');
                  }}
                  className="mt-3 w-full rounded-xl border border-[#2B2320] bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                >
                  Save External Feed
                </button>
              </div>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* Multi-Step Create / Edit Listing Wizard Modal (portaled above bottom nav) */}
      {wizardOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-listing-wizard-title"
            data-testid="host-listing-wizard"
            className="fixed inset-0 z-[60] flex items-center justify-center bg-[#2B2320]/45 p-3 sm:p-4 backdrop-blur-[2px]"
          >
            <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-2xl">
              {/* Wizard header */}
              <div className="flex items-center justify-between border-b border-[#E8E2D9] px-5 py-4 sm:px-6">
                <div>
                  <h2
                    id="create-listing-wizard-title"
                    className="font-editorial text-xl font-semibold text-[#231D1A]"
                  >
                    {editingListing ? 'Edit your listing' : replacing ? 'Move your listing' : 'List your home'}
                  </h2>
                  <p className="mt-0.5 text-xs text-[#6B625C]">
                    Step {wizardStep} of 3 ·{' '}
                    {wizardStep === 1
                      ? 'Location'
                      : wizardStep === 2
                        ? 'Details & pricing'
                        : 'Photos'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setWizardOpen(false)}
                  aria-label="Close listing wizard"
                  className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              {/* Stepper progress bar */}
              <div className="grid grid-cols-3 gap-1 border-b border-[#E8E2D9] bg-[#FAF9F6] px-5 py-2.5 sm:px-6">
                {[
                  { step: 1 as const, label: '1. Location' },
                  { step: 2 as const, label: '2. Details & pricing' },
                  { step: 3 as const, label: '3. Photos' },
                ].map(({ step, label }) => (
                  <button
                    key={step}
                    type="button"
                    onClick={() => {
                      if (step > 1 && wizardStep === 1) {
                        const problem = newListingLocationProblem();
                        if (problem) {
                          setLocationStepError(problem);
                          return;
                        }
                      }
                      if (step === 3 && wizardStep === 2 && !validateStep2()) return;
                      if (step === 3 && wizardStep === 1) {
                        if (!wTitle.trim() || !wDescription.trim() || Number(wNightlyRateInput) < 10) {
                          setWizardStep(2);
                          requestAnimationFrame(() => {
                            validateStep2();
                          });
                          return;
                        }
                      }
                      setWizardStep(step);
                    }}
                    className={`rounded-lg px-1 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer sm:text-xs ${
                      wizardStep === step
                        ? 'bg-[#2B2320] text-white'
                        : step < wizardStep
                          ? 'bg-[#E7F4ED] text-[#1F6E4A]'
                          : 'text-[#6B625C] hover:text-[#231D1A]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Step Body */}
              <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
                {wizardStep === 1 && (
                  <div className="space-y-3">
                    {replacing && (
                      <div
                        data-testid="replacement-notice"
                        className="space-y-2 rounded-xl border border-[#B86B21]/35 bg-[#F4EDE4]/70 px-3.5 py-3 text-xs text-[#4A3A2C]"
                      >
                        <p>
                          <strong className="font-semibold text-[#231D1A]">Replacing “{replacing.listing.title}”.</strong> Set the
                          correct location below. The new listing starts with this listing’s details, prices and photos; existing
                          bookings, messages and reviews stay with the old listing.
                        </p>
                        <label className="flex items-center gap-2 font-medium text-[#231D1A] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={archiveReplaced}
                            onChange={(e) => setArchiveReplaced(e.target.checked)}
                            className="h-4 w-4 rounded accent-[#B86B21] cursor-pointer"
                          />
                          Archive the old listing after publishing (guests can no longer find or book it)
                        </label>
                      </div>
                    )}
                    <p className="text-xs text-[#6B625C]">
                      {editingListing
                        ? 'Review your listing’s location, or continue to update details, pricing, cancellation policy and photos.'
                        : 'Search for your address, use your current location, or tap the map, then drag the pin onto your home. Guests see only the general area.'}
                    </p>
                    <HostLocationPicker
                      draft={wLoc}
                      onDraftChange={(update) => {
                        setLocationStepError(null);
                        setWLoc(update);
                      }}
                      showDevDetails={showDevDetails}
                      onRefreshFixedLabel={editingListing ? refreshFixedLabel : undefined}
                      onRelocate={
                        editingListing
                          ? () => {
                              const item = editingListing;
                              startReplacement(item);
                            }
                          : undefined
                      }
                    />
                    {locationStepError && (
                      <p role="alert" data-testid="location-step-error" className="text-xs font-semibold text-[#C83E37]">
                        {locationStepError}
                      </p>
                    )}

                    {!editingListing && wLoc.point && (
                      <>
                        <PublicPrivacySelector
                          point={wLoc.point}
                          address={wLoc.address}
                          fallbackLabel={wLoc.label}
                          placeType={wLoc.placeType}
                          resolution={wResolution}
                          onChangeResolution={setWResolution}
                        />

                        <div className="rounded-2xl border border-[#E8E2D9] bg-white p-4">
                          <button
                            type="button"
                            data-testid="toggle-wizard-private-details"
                            onClick={() => setWPrivateFormOpen((v) => !v)}
                            className="flex w-full items-center justify-between gap-2 text-left text-xs font-semibold text-[#231D1A] cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Lock className="h-3.5 w-3.5 text-[#1F6E4A]" aria-hidden="true" />
                              Private street address &amp; arrival details (optional now, stored on your device only)
                            </span>
                            <span className="text-[#B86B21]">{wPrivateFormOpen ? 'Hide' : 'Enter details'}</span>
                          </button>

                          {wPrivateFormOpen && (
                            <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-[#F0EAE1] pt-3 sm:grid-cols-6">
                              <label className="sm:col-span-4">
                                <span className="mb-1 block text-[11px] font-semibold text-[#231D1A]">Street address</span>
                                <input
                                  type="text"
                                  value={wPrivateDetails.street_address}
                                  onChange={(e) =>
                                    setWPrivateDetails((d) => ({ ...d, street_address: e.target.value }))
                                  }
                                  className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs text-[#231D1A]"
                                />
                              </label>
                              <label className="sm:col-span-2">
                                <span className="mb-1 block text-[11px] font-semibold text-[#231D1A]">Property number</span>
                                <input
                                  type="text"
                                  value={wPrivateDetails.property_number}
                                  onChange={(e) =>
                                    setWPrivateDetails((d) => ({ ...d, property_number: e.target.value }))
                                  }
                                  className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs text-[#231D1A]"
                                />
                              </label>
                              <label className="sm:col-span-2">
                                <span className="mb-1 block text-[11px] font-semibold text-[#231D1A]">Unit / flat</span>
                                <input
                                  type="text"
                                  value={wPrivateDetails.unit}
                                  onChange={(e) =>
                                    setWPrivateDetails((d) => ({ ...d, unit: e.target.value }))
                                  }
                                  className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs text-[#231D1A]"
                                />
                              </label>
                              <label className="sm:col-span-2">
                                <span className="mb-1 block text-[11px] font-semibold text-[#231D1A]">Postcode</span>
                                <input
                                  type="text"
                                  value={wPrivateDetails.postcode}
                                  onChange={(e) =>
                                    setWPrivateDetails((d) => ({ ...d, postcode: e.target.value }))
                                  }
                                  className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs text-[#231D1A]"
                                />
                              </label>
                              <label className="sm:col-span-2">
                                <span className="mb-1 block text-[11px] font-semibold text-[#231D1A]">Country</span>
                                <input
                                  type="text"
                                  value={wPrivateDetails.country}
                                  onChange={(e) =>
                                    setWPrivateDetails((d) => ({ ...d, country: e.target.value }))
                                  }
                                  className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs text-[#231D1A]"
                                />
                              </label>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {wizardStep === 2 && (() => {
                  const parsedBaseNightly = Number(wNightlyRateInput);
                  const hasValidBase = Number.isFinite(parsedBaseNightly) && parsedBaseNightly >= 10;
                  const previewWeekendNightly = hasValidBase
                    ? Math.round(parsedBaseNightly * (1 + Math.max(0, wWeekendPct) / 100))
                    : null;

                  return (
                  <div className="space-y-5">
                    {/* Listing Identity & Capacity */}
                    <div className="space-y-3.5">
                      <label className="block">
                        <span className="mb-1 block text-xs font-semibold text-[#231D1A]">
                          Listing title *
                        </span>
                        <input
                          ref={titleInputRef}
                          type="text"
                          value={wTitle}
                          onChange={(e) => {
                            setWTitle(e.target.value);
                            if (step2Errors.title && e.target.value.trim()) {
                              setStep2Errors((prev) => ({ ...prev, title: undefined }));
                            }
                          }}
                          aria-invalid={Boolean(step2Errors.title)}
                          placeholder="e.g. Sunlit Santos Loft with River Terrace"
                          className={`w-full rounded-xl border bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:outline-none ${
                            step2Errors.title
                              ? 'border-[#C83E37] bg-[#FDF2F1] focus:border-[#C83E37]'
                              : 'border-[#E8E2D9] focus:border-[#B86B21]'
                          }`}
                        />
                        {step2Errors.title && (
                          <span role="alert" className="mt-1 block text-xs font-medium text-[#C83E37]">
                            {step2Errors.title}
                          </span>
                        )}
                      </label>

                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Max guests
                          <input
                            type="number"
                            min={1}
                            max={16}
                            value={wMaxGuests}
                            onChange={(e) => setWMaxGuests(Math.max(1, Number(e.target.value)))}
                            className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm tabular-nums focus:border-[#B86B21] focus:outline-none"
                          />
                        </label>
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Bedrooms
                          <input
                            type="number"
                            min={0}
                            max={10}
                            value={wBedrooms}
                            onChange={(e) => setWBedrooms(Math.max(0, Number(e.target.value)))}
                            className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm tabular-nums focus:border-[#B86B21] focus:outline-none"
                          />
                        </label>
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Category
                          <select
                            value={wCategory}
                            onChange={(e) => setWCategory(e.target.value as ListingCategory)}
                            className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm focus:border-[#B86B21] focus:outline-none"
                          >
                            {(
                              [
                                'City Loft',
                                'Coastal',
                                'Countryside',
                                'Remote Work',
                                'Eco-Stay',
                                'Family',
                                'Unique',
                              ] as ListingCategory[]
                            ).map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Property type
                          <input
                            type="text"
                            value={wPropertyType}
                            onChange={(e) => setWPropertyType(e.target.value)}
                            className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm focus:border-[#B86B21] focus:outline-none"
                          />
                        </label>
                      </div>
                    </div>

                    {/* Card 1: Base & Weekend Pricing */}
                    <section
                      data-testid="wizard-card-base-pricing"
                      className="space-y-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4"
                    >
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                          Base &amp; Weekend Pricing
                        </h3>
                        <p className="mt-0.5 text-[11px] text-[#6B625C]">
                          Set your standard weekday rate, one-time cleaning fee, and optional Friday–Saturday surcharge.
                        </p>
                      </div>

                      <label className="block text-xs font-semibold text-[#231D1A]">
                        <span className="block">Pricing currency</span>
                        <select
                          value={wPriceCurrency}
                          onChange={(e) => setWPriceCurrency(e.target.value as PriceCurrency)}
                          className="mt-1 block w-full rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm focus:border-[#B86B21] focus:outline-none sm:w-64"
                        >
                          <option value="GBP">British Pound (GBP £)</option>
                          <option value="EUR">Euro (EUR €)</option>
                          <option value="USD">US Dollar (USD $)</option>
                        </select>
                        <span className="mt-1 block text-[11px] font-normal text-[#6B625C]">
                          All your prices are set and quoted in this currency. On the test network guests pay the same
                          amounts in HHT-{wPriceCurrency} test credits, which have no monetary value. Guests who browse in
                          another currency see a converted estimate.
                        </span>
                      </label>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Base nightly rate ({getCurrencyOption(wPriceCurrency).symbol}) *
                          <input
                            ref={nightlyInputRef}
                            type="number"
                            min={10}
                            value={wNightlyRateInput}
                            onChange={(e) => {
                              setWNightlyRateInput(e.target.value);
                              if (step2Errors.nightlyRate && Number(e.target.value) >= 10) {
                                setStep2Errors((prev) => ({ ...prev, nightlyRate: undefined }));
                              }
                            }}
                            aria-invalid={Boolean(step2Errors.nightlyRate)}
                            className={`mt-1 w-full rounded-xl border bg-white px-3 py-2 text-sm tabular-nums focus:outline-none ${
                              step2Errors.nightlyRate
                                ? 'border-[#C83E37] bg-[#FDF2F1]'
                                : 'border-[#E8E2D9] focus:border-[#B86B21]'
                            }`}
                          />
                          {step2Errors.nightlyRate && (
                            <span role="alert" className="mt-1 block text-[11px] font-medium text-[#C83E37]">
                              {step2Errors.nightlyRate}
                            </span>
                          )}
                        </label>

                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Cleaning fee ({getCurrencyOption(wPriceCurrency).symbol})
                          <input
                            type="number"
                            min={0}
                            value={wCleaningFee}
                            onChange={(e) => setWCleaningFee(Math.max(0, Number(e.target.value)))}
                            className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm tabular-nums focus:border-[#B86B21] focus:outline-none"
                          />
                        </label>

                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Weekend surcharge (%)
                          <div className="relative mt-1">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={wWeekendPct}
                              onChange={(e) => setWWeekendPct(Math.max(0, Number(e.target.value)))}
                              aria-label="Weekend surcharge (%)"
                              className="w-full rounded-xl border border-[#E8E2D9] bg-white py-2 pl-3 pr-8 text-sm tabular-nums focus:border-[#B86B21] focus:outline-none"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#6B625C]"
                            >
                              %
                            </span>
                          </div>
                        </label>
                      </div>

                      {previewWeekendNightly !== null && (
                        <div
                          data-testid="weekend-rate-preview"
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs tabular-nums"
                        >
                          <span className="text-[#6B625C]">
                            {wWeekendPct > 0
                              ? `Weekend surcharge (+${wWeekendPct}% on Fri & Sat nights)`
                              : 'No weekend surcharge — same rate every night'}
                          </span>
                          <span className="font-semibold text-[#231D1A]">
                            Fri–Sat rate: {getCurrencyOption(wPriceCurrency).symbol}{previewWeekendNightly}/night
                          </span>
                        </div>
                      )}
                    </section>

                    {/* Card 2: Discounts & Special Offers */}
                    <section
                      data-testid="wizard-card-discounts"
                      className="space-y-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                            <Tag className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                            <span>Discounts &amp; Special Offers</span>
                          </h3>
                          <p className="mt-0.5 text-[11px] text-[#6B625C]">
                            Reward longer stays or highlight a limited-time promotion. Each stay gets the single largest discount.
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Weekly (%) <span className="font-normal text-[#6B625C]">· 7+ nights</span>
                          <div className="relative mt-1">
                            <input
                              type="number"
                              min={0}
                              max={60}
                              value={wWeeklyPct}
                              onChange={(e) => setWWeeklyPct(Math.max(0, Number(e.target.value)))}
                              className="w-full rounded-xl border border-[#E8E2D9] bg-white py-2 pl-3 pr-8 text-sm font-normal tabular-nums focus:border-[#B86B21] focus:outline-none"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#6B625C]"
                            >
                              %
                            </span>
                          </div>
                        </label>
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Monthly (%) <span className="font-normal text-[#6B625C]">· 28+ nights</span>
                          <div className="relative mt-1">
                            <input
                              type="number"
                              min={0}
                              max={70}
                              value={wMonthlyPct}
                              onChange={(e) => setWMonthlyPct(Math.max(0, Number(e.target.value)))}
                              className="w-full rounded-xl border border-[#E8E2D9] bg-white py-2 pl-3 pr-8 text-sm font-normal tabular-nums focus:border-[#B86B21] focus:outline-none"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#6B625C]"
                            >
                              %
                            </span>
                          </div>
                        </label>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Special offer label
                          <input
                            type="text"
                            value={wOfferLabel}
                            onChange={(e) => setWOfferLabel(e.target.value)}
                            placeholder="e.g. Opening Deal"
                            className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm font-normal text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                          />
                        </label>
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          Discount (%)
                          <div className="relative mt-1">
                            <input
                              type="number"
                              min={0}
                              max={60}
                              value={wOfferPercent}
                              onChange={(e) => setWOfferPercent(Math.max(0, Number(e.target.value)))}
                              aria-label="Discount (%)"
                              className="w-full rounded-xl border border-[#E8E2D9] bg-white py-2 pl-3 pr-8 text-sm font-normal tabular-nums focus:border-[#B86B21] focus:outline-none"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#6B625C]"
                            >
                              %
                            </span>
                          </div>
                        </label>
                      </div>
                    </section>

                    {/* Card 3: HoloFuel Payments */}
                    <section
                      data-testid="wizard-card-holofuel"
                      className="space-y-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4"
                    >
                      <label className="flex cursor-pointer items-start justify-between gap-3">
                        <div>
                          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                            <Coins className="h-3.5 w-3.5 text-[#4338CA]" aria-hidden="true" />
                            <span>HoloFuel estimate (demo)</span>
                          </span>
                          <p className="mt-0.5 text-[11px] text-[#6B625C]">
                            Show guests an indicative HoloFuel figure next to your prices. It is a demo estimate only:
                            HoloFuel payment is not available, and stays are paid in HHT test credits.
                          </p>
                        </div>
                        <span className="mt-0.5 inline-flex shrink-0 items-center gap-2 text-xs font-semibold text-[#231D1A]">
                          <span>Show HF estimate</span>
                          <input
                            type="checkbox"
                            checked={wAcceptsHf}
                            onChange={(e) => setWAcceptsHf(e.target.checked)}
                            className="h-4 w-4 cursor-pointer rounded accent-[#4338CA]"
                          />
                        </span>
                      </label>

                      {wAcceptsHf && (
                        <label className="block text-xs font-semibold text-[#231D1A]">
                          HF/night for the estimate (optional)
                          <input
                            type="number"
                            min={1}
                            value={wNightlyHf}
                            onChange={(e) => setWNightlyHf(e.target.value)}
                            placeholder="Leave blank to convert at the demo rate"
                            className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm font-normal tabular-nums focus:border-[#B86B21] focus:outline-none"
                          />
                        </label>
                      )}
                    </section>

                    {/* Selectable Cancellation Policy Cards */}
                    <div>
                      <span className="block text-xs font-semibold text-[#231D1A]">
                        Cancellation policy
                      </span>
                      <div
                        role="radiogroup"
                        aria-label="Cancellation policy"
                        data-testid="wizard-cancellation-cards"
                        className="mt-2 grid grid-cols-1 gap-2.5"
                      >
                        {Object.values(CANCELLATION_POLICY_TIERS).map((tier) => {
                          const selected = wPolicy === tier.tier;
                          return (
                            <button
                              key={tier.tier}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() => setWPolicy(tier.tier)}
                              className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                                selected
                                  ? 'border-[#B86B21] bg-[#F4EDE4]/70'
                                  : 'border-[#E8E2D9] bg-[#FAF9F6] hover:border-[#D4CBC0]'
                              }`}
                            >
                              <span
                                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                  selected
                                    ? 'border-[#B86B21] bg-[#B86B21]'
                                    : 'border-[#D4CBC0] bg-white'
                                }`}
                              >
                                {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-bold text-[#231D1A]">
                                    {tier.tier}
                                  </span>
                                  <span className="text-[11px] font-medium text-[#1F6E4A]">
                                    {tier.tagline}
                                  </span>
                                </div>
                                <p className="mt-1 text-xs leading-relaxed text-[#6B625C]">
                                  {tier.summary}
                                </p>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold text-[#231D1A]">Amenities</span>
                      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {AVAILABLE_AMENITIES.map((amenity) => {
                          const selected = wAmenities.includes(amenity);
                          return (
                            <button
                              key={amenity}
                              type="button"
                              onClick={() =>
                                setWAmenities((prev) =>
                                  prev.includes(amenity)
                                    ? prev.filter((a) => a !== amenity)
                                    : [...prev, amenity],
                                )
                              }
                              className={`rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
                                selected
                                  ? 'border-[#2B2320] bg-[#F4EDE4] font-semibold text-[#231D1A]'
                                  : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                              }`}
                            >
                              {amenity}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <label htmlFor="wizard-desc" className="text-xs font-semibold text-[#231D1A]">
                          Description *
                        </label>
                      </div>
                      <textarea
                        ref={descriptionInputRef}
                        id="wizard-desc"
                        rows={4}
                        value={wDescription}
                        onChange={(e) => {
                          setWDescription(e.target.value);
                          if (step2Errors.description && e.target.value.trim()) {
                            setStep2Errors((prev) => ({ ...prev, description: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(step2Errors.description)}
                        placeholder="Describe the natural light, neighbourhood character, and workspace setup…"
                        className={`w-full rounded-xl border bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:outline-none ${
                          step2Errors.description
                            ? 'border-[#C83E37] bg-[#FDF2F1]'
                            : 'border-[#E8E2D9] focus:border-[#B86B21]'
                        }`}
                      />
                      {step2Errors.description && (
                        <span role="alert" className="mt-1 block text-xs font-medium text-[#C83E37]">
                          {step2Errors.description}
                        </span>
                      )}
                    </div>
                  </div>
                  );
                })()}

                {wizardStep === 3 && (
                  <div className="space-y-4">
                    {!editingListing && wLoc.point && (() => {
                      const confirmLabel =
                        formatPublicAreaLabel(wLoc.address, wLoc.label, wResolution, wLoc.placeType) || wLoc.label;
                      const levelInfo = getPublicPrivacyLevel(wResolution);
                      const area = publicArea(wLoc.point, wResolution);
                      const parts = wLoc.address ?? parseAreaLabel(confirmLabel);
                      const textWarning = hasPreciseLocationWarning(`${wTitle} ${wDescription}`);
                      return (
                      <section
                        data-testid="location-confirmation"
                        className="space-y-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                              <MapPin className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                              Confirm your home’s location &amp; public area
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[#6B625C]">
                              The public area and privacy level ({levelInfo.label}) cannot be changed after publishing
                              without creating a replacement listing.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setWizardStep(1)}
                            className="shrink-0 text-[11px] font-semibold text-[#B86B21] underline underline-offset-2 cursor-pointer"
                          >
                            Change
                          </button>
                        </div>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <PropertyAreaMap
                            location={area.centre}
                            publicCell={area.cell}
                            publicResolution={wResolution}
                            mode="approximate"
                            interactive={false}
                            className="h-40 w-full overflow-hidden rounded-xl border border-[#E8E2D9]"
                            testId="location-confirmation-public-map"
                          />
                          <PropertyAreaMap
                            location={wLoc.point}
                            mode="exact"
                            interactive={false}
                            className="h-40 w-full overflow-hidden rounded-xl border border-[#E8E2D9]"
                            testId="location-confirmation-map"
                          />
                          <dl className="space-y-1.5 text-xs">
                            <div>
                              <dt className="text-[11px] text-[#6B625C]">Shown to guests as</dt>
                              <dd className="font-semibold text-[#231D1A]" data-testid="confirm-location-label">{confirmLabel}</dd>
                            </div>
                            <div>
                              <dt className="text-[11px] text-[#6B625C]">Public privacy level</dt>
                              <dd className="text-[#231D1A]" data-testid="confirm-location-privacy">{levelInfo.label}</dd>
                            </div>
                            {parts.city && (
                              <div>
                                <dt className="text-[11px] text-[#6B625C]">Town or city</dt>
                                <dd className="text-[#231D1A]">{parts.city}</dd>
                              </div>
                            )}
                            {parts.country && (
                              <div>
                                <dt className="text-[11px] text-[#6B625C]">Country</dt>
                                <dd className="text-[#231D1A]" data-testid="confirm-location-country">{parts.country}</dd>
                              </div>
                            )}
                          </dl>
                        </div>
                        {textWarning && (
                          <p className="rounded-xl border border-[#F59E0B]/40 bg-[#FFFBEB] px-3 py-2 text-[11px] font-medium text-[#92400E]">
                            {textWarning}
                          </p>
                        )}
                        <label className="flex items-start gap-2 text-xs font-medium text-[#231D1A] cursor-pointer">
                          <input
                            type="checkbox"
                            data-testid="location-ack"
                            checked={wLocationAck}
                            onChange={(e) => setWLocationAck(e.target.checked)}
                            className="mt-0.5 h-4 w-4 rounded accent-[#B86B21] cursor-pointer"
                          />
                          <span>
                            I confirm the private pin is on my home, and I approve the public preview ({confirmLabel},{' '}
                            {levelInfo.shortLabel}).
                          </span>
                        </label>
                      </section>
                      );
                    })()}
                    {/* Drag-and-drop Photo Uploader */}
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDraggingFiles(true);
                      }}
                      onDragLeave={() => setIsDraggingFiles(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsDraggingFiles(false);
                        handleUploadFiles(e.dataTransfer.files);
                      }}
                      className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
                        isDraggingFiles
                          ? 'border-[#B86B21] bg-[#F4EDE4]'
                          : 'border-[#E8E2D9] bg-[#FAF9F6]'
                      }`}
                    >
                      <ImagePlus className="h-7 w-7 text-[#6B625C]" aria-hidden="true" />
                      <p className="mt-2 text-sm font-semibold text-[#231D1A]">
                        Drop up to 10 photos here ({wPhotos.length}/10)
                      </p>
                      <p className="mt-0.5 text-xs text-[#6B625C]">
                        Upload crisp, well-lit photos of your home. Choose your favourite as the cover photo.
                      </p>
                      <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513]">
                        <span>Choose files</span>
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={(e) => handleUploadFiles(e.target.files)}
                          className="sr-only"
                        />
                      </label>
                    </div>

                    {/* Quick editorial sample photos for instant preview testing */}
                    <div>
                      <span className="block text-xs font-semibold text-[#6B625C]">
                        Or add sample interior photos
                      </span>
                      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {SAMPLE_STOCK_PHOTOS.map((sample) => (
                          <button
                            key={sample.url}
                            type="button"
                            onClick={() => handleAddSamplePhoto(sample)}
                            className="group relative aspect-[4/3] overflow-hidden rounded-xl border border-[#E8E2D9] cursor-pointer"
                          >
                            <PhotoImg
                              storageUrl={sample.url}
                              alt={sample.caption}
                              className="h-full w-full object-cover transition-transform group-hover:scale-105"
                            />
                            <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-[10px] font-semibold text-white">
                              + Add
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Uploaded Photo List with Cover Toggle & Captions */}
                    {wPhotos.length > 0 && (
                      <div className="space-y-2.5">
                        {wPhotos.map((photo) => (
                          <div
                            key={photo.id}
                            className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[#E8E2D9] bg-white p-2.5 sm:flex-nowrap sm:gap-3"
                          >
                            <div className="h-14 w-18 shrink-0 overflow-hidden rounded-lg bg-[#EFECE5] sm:h-16 sm:w-20">
                              <PhotoImg
                                storageUrl={photo.storageUrl}
                                alt={photo.caption}
                                className="h-full w-full object-cover"
                              />
                            </div>
                            <div className="min-w-0 flex-1 space-y-1">
                              <input
                                type="text"
                                value={photo.caption}
                                onChange={(e) =>
                                  setWPhotos((prev) =>
                                    prev.map((p) =>
                                      p.id === photo.id ? { ...p, caption: e.target.value } : p,
                                    ),
                                  )
                                }
                                aria-label="Photo caption"
                                placeholder="Caption…"
                                className="w-full rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1 text-xs text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                              />
                              {showDevDetails && (
                                <div className="truncate font-mono text-[10px] text-[#6B625C]">
                                  {photo.storageUrl}
                                </div>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setWPhotos((prev) =>
                                    prev.map((p) => ({ ...p, isCover: p.id === photo.id })),
                                  )
                                }
                                aria-label="Set as cover photo"
                                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                                  photo.isCover
                                    ? 'bg-[#B86B21] text-white'
                                    : 'border border-[#E8E2D9] text-[#6B625C] hover:text-[#231D1A]'
                                }`}
                              >
                                <Star className="h-3 w-3" aria-hidden="true" />
                                <span>{photo.isCover ? 'Cover' : 'Set cover'}</span>
                              </button>

                              {!photo.isExisting && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setWPhotos((prev) => prev.filter((p) => p.id !== photo.id))
                                  }
                                  aria-label="Remove photo"
                                  className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#FDF2F1] hover:text-[#C83E37] cursor-pointer"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Wizard Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[#E8E2D9] px-5 py-4 sm:px-6">
                <button
                  type="button"
                  onClick={() => {
                    if (wizardStep === 1) setWizardOpen(false);
                    else setWizardStep((s) => (s - 1) as 1 | 2 | 3);
                  }}
                  className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                >
                  {wizardStep === 1 ? 'Cancel' : 'Back'}
                </button>

                <div className="flex items-center gap-2.5">
                  {wizardStep < 3 && (
                    <button
                      type="button"
                      data-testid="wizard-continue-btn"
                      onClick={() => {
                        if (wizardStep === 1) {
                          const problem = newListingLocationProblem();
                          if (problem) {
                            setLocationStepError(problem);
                            return;
                          }
                        }
                        if (wizardStep === 2 && !validateStep2()) return;
                        setWizardStep((s) => (s + 1) as 1 | 2 | 3);
                      }}
                      className={`rounded-xl px-5 py-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                        editingListing
                          ? 'border border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
                          : 'bg-[#2B2320] text-white hover:bg-[#1A1513] active:bg-[#120E0D]'
                      }`}
                    >
                      Continue
                    </button>
                  )}

                  {(editingListing || wizardStep === 3) && (
                    <button
                      type="button"
                      data-testid="wizard-save-btn"
                      disabled={publishing || (!editingListing && (!wLocationAck || locationProblem(wLoc) !== null))}
                      title={!editingListing && !wLocationAck ? 'Confirm your home’s location first' : undefined}
                      onClick={handlePublishListing}
                      className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:opacity-50 cursor-pointer"
                    >
                      {publishing && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>{editingListing ? 'Save changes' : 'Publish listing'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Host P2P Messages Drawer (accessible for Pending, Accepted, Declined & Cancelled requests) */}
      {messageBooking &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="host-messages-drawer-title"
            className="fixed inset-0 z-50 flex justify-end bg-[#2B2320]/40 backdrop-blur-[2px]"
          >
            <div className="flex h-full w-full max-w-md flex-col border-l border-[#E8E2D9] bg-white shadow-2xl">
              <div className="border-b border-[#E8E2D9] px-5 py-4">
                <div className="flex items-center justify-between">
                  <h2
                    id="host-messages-drawer-title"
                    className="font-editorial text-lg font-semibold text-[#231D1A]"
                  >
                    Guest Messages
                  </h2>
                  <button
                    type="button"
                    onClick={() => setMessageBooking(null)}
                    aria-label="Close messages drawer"
                    className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
                <p className="mt-1 text-xs text-[#6B625C]">
                  {listingsMap[messageBooking.request.listing_hash]?.listing.title ?? 'Your Listing'} ·{' '}
                  {formatRangeShort(
                    messageBooking.request.check_in,
                    messageBooking.request.check_out,
                  )}
                  {messageBooking.response ? ` (${messageBooking.response.decision})` : ' (Pending)'}
                </p>
                <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-[#F4EDE4] px-2.5 py-1.5 text-[11px] font-medium text-[#6B625C]">
                  <Lock className="h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                  <span>Direct P2P Holochain thread · Synced across host &amp; guest</span>
                </div>
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto bg-[#FAF9F6] p-5">
                {loadingMessages ? (
                  <p className="text-center text-xs text-[#6B625C]">Loading thread…</p>
                ) : threadMessages.length === 0 ? (
                  <p className="text-center text-xs text-[#6B625C]">
                    No messages yet in this thread.
                  </p>
                ) : (
                  threadMessages.map((msg) => {
                    const mine = msg.sender === adapter.myAgent;
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
                      >
                        <span className="mb-1 text-[11px] text-[#6B625C]">{msg.sender_label}</span>
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                            mine
                              ? 'bg-[#2B2320] text-white'
                              : 'border border-[#E8E2D9] bg-white text-[#231D1A]'
                          }`}
                        >
                          {msg.body}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <form
                onSubmit={handleSendHostMessage}
                className="flex items-center gap-2 border-t border-[#E8E2D9] bg-white p-4"
              >
                <input
                  type="text"
                  value={draftMessage}
                  onChange={(e) => setDraftMessage(e.target.value)}
                  placeholder="Write a reply to your guest…"
                  aria-label="Host message text"
                  className="flex-1 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sendingMessage || !draftMessage.trim()}
                  aria-label="Send host message"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#2B2320] text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:opacity-50 cursor-pointer"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            </div>
          </div>,
          document.body,
        )}

      {/* Host Cancel Upcoming Booking Confirmation Modal */}
      {cancelTarget &&
        createPortal(
          <CancelBookingDialog
            adapter={adapter}
            booking={incomingRequests.find((r) => r.request_hash === cancelTarget.request_hash) ?? cancelTarget}
            listing={listingsMap[cancelTarget.request.listing_hash]?.listing}
            viewer="host"
            onClose={() => setCancelTarget(null)}
            onDone={async (message) => {
              await onRefresh();
              onToast(message);
            }}
            onError={(message) => onToast(message, true)}
          />,
          document.body,
        )}

      {offersFor && (
        <PricingOffersManager
          adapter={adapter}
          listing={myListings.find((l) => l.listing_hash === offersFor.listing_hash) ?? offersFor}
          requests={incomingRequests.filter((r) => r.request.listing_hash === offersFor.listing_hash)}
          onClose={() => setOffersFor(null)}
          onSaved={async (message) => {
            await onRefresh();
            onToast(message);
          }}
          onError={(message) => onToast(message, true)}
        />
      )}

      {privateDetailsFor && (
        <PrivatePropertyDetailsModal
          adapter={adapter}
          listingView={myListings.find((l) => l.listing_hash === privateDetailsFor.listing_hash) ?? privateDetailsFor}
          onClose={() => setPrivateDetailsFor(null)}
          onRelocate={(lv) => {
            setPrivateDetailsFor(null);
            startReplacement(lv);
          }}
          onSaved={async (message) => {
            const targetHash = privateDetailsFor.listing_hash;
            if (adapter.getMyPrivatePropertyDetails) {
              try {
                const [priv, acc] = await Promise.all([
                  adapter.getMyPrivatePropertyDetails(targetHash),
                  adapter.getMyAccessDetails ? adapter.getMyAccessDetails(targetHash) : Promise.resolve(null),
                ]);
                setPrivateSummaryByHash((prev) => ({
                  ...prev,
                  [targetHash]: {
                    loaded: true,
                    hasPrivateAddress: Boolean(
                      priv && (priv.street_address.trim() || priv.arrival_instructions.trim()),
                    ),
                    hasAccessDetails: Boolean(acc && acc.access_instructions.trim()),
                  },
                }));
              } catch {
                // ignore
              }
            }
            await onRefresh();
            onToast(message);
          }}
          onError={(message) => onToast(message, true)}
        />
      )}

      <HidePropertyModal
        listing={hideTarget}
        coverUrl={hideTarget ? photosByHash[hideTarget.listing_hash]?.[0]?.storage_url ?? '' : ''}
        submitting={Boolean(hideTarget && togglingHash === hideTarget.listing_hash)}
        onCancel={() => setHideTarget(null)}
        onConfirm={() => {
          if (hideTarget) void handleSetListingStatus(hideTarget, 'Archived');
        }}
      />

      <RestoreReplacedPropertyModal
        target={restoreReplacedTarget}
        submitting={Boolean(
          restoreReplacedTarget && togglingHash === restoreReplacedTarget.item.listing_hash,
        )}
        onCancel={() => setRestoreReplacedTarget(null)}
        onConfirm={() => {
          if (restoreReplacedTarget) {
            void handleSetListingStatus(restoreReplacedTarget.item, 'Active');
          }
        }}
      />
    </div>
  );
}
