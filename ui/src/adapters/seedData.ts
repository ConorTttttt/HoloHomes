import type { PhotoCategory } from '../features/media/types';
import { publicLocationEncoding } from '../lib/publicArea';
import { isoDateToUnixUs, relativeIsoDate } from '../lib/dates';
import type { BookingLifecycle } from '../lib/bookingLifecycle';
import { EMPTY_PRIVATE_DETAILS, type PrivateDetailsInput } from './privateLocation';
import type { CurrencyCode } from '../lib/currency';
import type {
  ActionHash,
  AgentPubKey,
  BookingRequest,
  BookingResponse,
  BookingView,
  HcRecord,
  IdentityLink,
  Listing,
  ListingExtras,
  ListingPhoto,
  ListingView,
  ReviewView,
  SavedTripList,
} from './HomesDemoAdapter';

export const MY_AGENT_PUBKEY: AgentPubKey = 'uhCAk7mR9xQ2vP4nL8wT1cY6bK3fD5sJ0hN2gE4uZ8aV1xM';

export const HOST_AGENTS = {
  self: MY_AGENT_PUBKEY,
  inês: 'uhCAk2pL8vN4qW9xR1mT7bC5kF3jH6yD0sG8eU4aZ2wP9nQ',
  mateo: 'uhCAk9wT3bK7fD1sJ5hN8gE2uZ4aV6xM0mR3qP9nL2vY7cK',
  clara: 'uhCAk4nL6wT9cY2bK8fD0sJ3hN5gE7uZ1aV4xM9mR2qP6vN',
  callum: 'uhCAk8bK1fD5sJ9hN3gE6uZ2aV7xM4mR0qP8nL5wT1cY3vQ',
  freya: 'uhCAk5sJ2hN7gE4uZ9aV1xM6mR8qP3nL0wT5cY2bK7fD4pR',
  jordi: 'uhCAk3gE8uZ5aV2xM7mR1qP4nL9wT6cY0bK3fD8sJ5hN2kL',
  sanne: 'uhCAk6aV3xM9mR4qP1nL7wT2cY8bK5fD0sJ6hN3gE9uZ4vW',
} as const;

export const FLOWSTA_VAULT_AGENTS = {
  inês: 'uhCAkFlw1n3sV4u1t9xR2mT7bC5kF3jH6yD0sG8eU4aZ2wP',
  mateo: 'uhCAkFlwM4t3oV8u1t3bK7fD1sJ5hN8gE2uZ4aV6xM0mR3',
  clara: 'uhCAkFlwC14r4V9u1t6wT9cY2bK8fD0sJ3hN5gE7uZ1aV4',
  callum: 'uhCAkFlwC411uV2u1t1fD5sJ9hN3gE6uZ2aV7xM4mR0qP8',
  sanne: 'uhCAkFlwS4nn3V7u1t3xM9mR4qP1nL7wT2cY8bK5fD0sJ6',
  reviewerElena: 'uhCAkFlwE13n4R3v1w8qP2nL4wT6cY9bK1fD3sJ5hN7gE2',
  reviewerTomas: 'uhCAkFlwT0m4sR3v1w5mR7qP1nL3wT9cY2bK6fD8sJ4hN0',
  reviewerNadia: 'uhCAkFlwN4d1aR3v1w2vN9qW4xR6mT1bC8kF0jH3yD7sG5',
} as const;

const IMG = {
  lisbonLoft: '/src/assets/images/lisbon_loft_living_1796428410688.jpg',
  lisbonTerrace: '/src/assets/images/lisbon_terrace_view_1796428409744.jpg',
  cornwallCottage: '/src/assets/images/cornwall_coastal_cottage_1796428409674.jpg',
  edinburghBedroom: '/src/assets/images/edinburgh_georgian_bedroom_1796428411875.jpg',
  amsterdamKitchen: '/src/assets/images/amsterdam_canal_kitchen_1796428411970.jpg',
  ecoCabin: '/src/assets/images/eco_cabin_workspace_1796428412915.jpg',
} as const;

/**
 * No demo content at all: the placeholder state a real standalone participant's page holds before its
 * live session exists (it must never show sample listings or request their stock photographs).
 */
export function buildEmptyMockState(): PersistedMockState {
  return {
    version: SEED_STORAGE_VERSION,
    listings: [],
    photos: {},
    bookings: [],
    reviews: {},
    identityLinks: {},
    hostBlockedRanges: {},
    savedListingHashes: [],
    savedTripLists: [],
    preferredCurrency: 'GBP',
    privateProperties: {},
    arrivalAcknowledgements: {},
  };
}

export type PersistedMockState = {
  version: number;
  listings: ListingView[];
  photos: Record<ActionHash, ListingPhoto[]>;
  bookings: BookingView[];
  reviews: Record<ActionHash, ReviewView[]>;
  identityLinks: Record<AgentPubKey, IdentityLink[]>;
  hostBlockedRanges?: Record<ActionHash, { check_in: number; check_out: number }[]>;
  savedListingHashes?: ActionHash[];
  savedTripLists?: SavedTripList[];
  preferredCurrency?: CurrencyCode;
  /**
   * Hosts' private property details, kept apart from `listings` as the zome keeps them on the
   * host's own chain. Only the mock adapter's private-location methods read them, for the host
   * or a confirmed guest.
   */
  privateProperties?: Record<ActionHash, MockPrivateProperty>;
  /** Corrected-address acknowledgements: request hash → acknowledged private-details version. */
  arrivalAcknowledgements?: Record<ActionHash, number>;
  /** Mock-only simulation of an offline host conductor for `askHostForArrivalInfo`. */
  mockHostOffline?: boolean;
  /** Mock-only lifecycle overrides for deterministic testing of escrow/sync/expired/completed states. */
  mockLifecycleOverrides?: Record<ActionHash, BookingLifecycle>;
};

export type MockPrivateProperty = {
  host: AgentPubKey;
  public_cell: string;
  exact_location: { lat: number; lng: number };
  details: PrivateDetailsInput;
  /** Bumped on every change; a correction after delivery needs the guest's acknowledgement. */
  version: number;
  /** Highest version that had a material change requiring guest acknowledgement. */
  materialVersion?: number;
  /** Human-readable change summary from the latest update (computed like arrival.rs). */
  changes?: string[];
  updated_at: number;
  access: { access_instructions: string; release_hours_before_check_in: number; updated_at: number } | null;
};

/** 5: booking free text moved into private conversations (docs/PRIVATE_MESSAGING.md). */
export const SEED_STORAGE_VERSION = 6;

function makeRecord<T>(hash: ActionHash, author: AgentPubKey, timestampUs: number, entry: T): HcRecord<T> {
  return {
    signed_action: {
      hashed: {
        hash,
        content: {
          author,
          timestamp: timestampUs,
        },
      },
    },
    entry: {
      Present: entry,
    },
  };
}

type SeedPropertyDef = {
  hash: ActionHash;
  author: AgentPubKey;
  title: string;
  description: string;
  lat: number;
  lng: number;
  max_guests: number;
  extras: ListingExtras;
  photos: { url: string; caption: string }[];
  busyOffsets: [number, number][]; // [startOffsetDays, endOffsetDays]
};

const SEED_PROPERTIES: SeedPropertyDef[] = [
  // 5 properties in & around Lisbon (centered near 38.7075, -9.1364)
  {
    hash: 'uhCkkLisbonAlfamaLoft000000000000000000000001',
    author: HOST_AGENTS.self,
    title: 'Sunlit Alfama Limestone Loft',
    description:
      'Restored 19th-century top-floor loft perched above Alfama’s terracotta rooftops with three arched French windows overlooking the Tagus. Lime-washed plaster walls, cool handmade tiles, fast fibre broadband, and a quiet morning terrace for coffee.',
    lat: 38.7118,
    lng: -9.1303,
    max_guests: 4,
    extras: {
      price_currency: 'GBP',
      nightly_price: 118,
      cleaning_fee: 28,
      category: 'City Loft',
      property_type: 'Entire loft',
      bedrooms: 2,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi', 'River View', 'Balcony', 'Full Kitchen', 'Washer', 'Air Conditioning'],
      cancellation_policy: 'Flexible',
      host_name: 'You',
      neighborhood: 'Alfama, Lisbon',
      accepts_holofuel: true,
      nightly_price_hf: 1120,
      weekend_multiplier: 1.15,
      discounts: {
        weekly_percent: 10,
        monthly_percent: 22,
        special_offer: {
          label: 'Winter Deal · 15% off',
          percent: 15,
        },
      },
    },
    photos: [
      { url: IMG.lisbonLoft, caption: 'Morning light across the arched Alfama living room' },
      { url: IMG.lisbonTerrace, caption: 'Private rooftop terrace looking toward the Tagus river' },
      { url: IMG.amsterdamKitchen, caption: 'Sunlit open kitchen with travertine prep island' },
      { url: IMG.edinburghBedroom, caption: 'Quiet primary bedroom dressed in unbleached Belgian linen' },
      { url: IMG.ecoCabin, caption: 'Dedicated walnut writing desk for focused remote work' },
    ],
    busyOffsets: [
      [4, 8],
      [17, 21],
    ],
  },
  {
    hash: 'uhCkkLisbonPrincipeTerrace0000000000000000002',
    author: HOST_AGENTS.inês,
    title: 'Príncipe Real Botanical Terrace',
    description:
      'Architectural apartment tucked beside the Botanical Garden with a bougainvillea-draped sunset terrace and uninterrupted views over Lisbon’s domes. Designed for slow mornings, local market cooking, and effortless walks into Chiado.',
    lat: 38.7163,
    lng: -9.1489,
    max_guests: 3,
    extras: {
      price_currency: 'GBP',
      nightly_price: 134,
      cleaning_fee: 30,
      category: 'Unique',
      property_type: 'Entire apartment',
      bedrooms: 1,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi', 'Terrace', 'Espresso Machine', 'Full Kitchen', 'Dedicated Workspace', 'Air Conditioning'],
      cancellation_policy: 'Flexible',
      host_name: 'Inês Ferreira',
      neighborhood: 'Príncipe Real, Lisbon',
      accepts_holofuel: false,
      weekend_multiplier: 1.18,
      discounts: {
        weekly_percent: 8,
        monthly_percent: 18,
        special_offer: {
          label: 'Early Bird · 10% off',
          percent: 10,
        },
      },
    },
    photos: [
      { url: IMG.lisbonTerrace, caption: 'Golden hour on the private bougainvillea terrace' },
      { url: IMG.lisbonLoft, caption: 'High-ceilinged salon with original cedar shutters' },
      { url: IMG.edinburghBedroom, caption: 'Serene sleeping quarters facing the courtyard' },
      { url: IMG.amsterdamKitchen, caption: 'Chef-ready kitchen stocked with Portuguese ceramics' },
      { url: IMG.cornwallCottage, caption: 'Dining area bathed in afternoon sun' },
    ],
    busyOffsets: [
      [2, 5],
      [12, 15],
    ],
  },
  {
    hash: 'uhCkkLisbonChiadoStudio0000000000000000000003',
    author: HOST_AGENTS.mateo,
    title: 'Chiado Architect’s Corner Flat',
    description:
      'Bright corner residence steps from Largo do Carmo featuring tall shuttered windows, oak parquet flooring, and a dedicated acoustic study nook. Ideal for two to four guests exploring central Lisbon on foot.',
    lat: 38.7106,
    lng: -9.1422,
    max_guests: 4,
    extras: {
      price_currency: 'GBP',
      nightly_price: 126,
      cleaning_fee: 25,
      category: 'Remote Work',
      property_type: 'Entire apartment',
      bedrooms: 2,
      bathrooms: 2,
      amenities: ['Fast Wi-Fi', 'Dedicated Workspace', 'Full Kitchen', 'Washer', 'Elevator', 'Air Conditioning'],
      cancellation_policy: 'Moderate',
      host_name: 'Mateo Silva',
      neighborhood: 'Chiado, Lisbon',
      accepts_holofuel: true,
      // Intentionally omitted nightly_price_hf to exercise indicative `est.` HF pricing
      weekend_multiplier: 1.12,
      discounts: {
        weekly_percent: 12,
        monthly_percent: 25,
      },
    },
    photos: [
      { url: IMG.amsterdamKitchen, caption: 'Open dining table and handmade zellige kitchen wall' },
      { url: IMG.lisbonLoft, caption: 'Sun-drenched living area overlooking Chiado rooftops' },
      { url: IMG.ecoCabin, caption: 'Ergonomic study desk with gigabit fibre' },
      { url: IMG.edinburghBedroom, caption: 'Second guest bedroom with blackout wooden shutters' },
      { url: IMG.lisbonTerrace, caption: 'Shared roof miradouro with sunset river views' },
    ],
    busyOffsets: [[9, 13]],
  },
  {
    hash: 'uhCkkLisbonEstrelaGarden000000000000000000004',
    author: HOST_AGENTS.inês,
    title: 'Estrela Park Quiet Family Townhouse',
    description:
      'Spacious two-storey Lisbon townhouse directly opposite Jardim da Estrela. Features a sunlit dining table for six, stocked family kitchen, quiet street-level entrance, and effortless access to the vintage Tram 28.',
    lat: 38.7135,
    lng: -9.1604,
    max_guests: 6,
    extras: {
      price_currency: 'GBP',
      nightly_price: 168,
      cleaning_fee: 40,
      category: 'Family',
      property_type: 'Entire townhouse',
      bedrooms: 3,
      bathrooms: 2,
      amenities: ['Fast Wi-Fi', 'Full Kitchen', 'Washer', 'Garden Patio', 'Crib Available', 'Air Conditioning'],
      cancellation_policy: 'Moderate',
      host_name: 'Inês Ferreira',
      neighborhood: 'Estrela, Lisbon',
      accepts_holofuel: false,
      weekend_multiplier: 1.15,
      discounts: {
        weekly_percent: 10,
        monthly_percent: 20,
      },
    },
    photos: [
      { url: IMG.edinburghBedroom, caption: 'Principal suite overlooking the cedar trees of Estrela' },
      { url: IMG.amsterdamKitchen, caption: 'Family-sized travertine island and oak dining room' },
      { url: IMG.lisbonLoft, caption: 'Generous salon with woven jute rug and olive tree' },
      { url: IMG.lisbonTerrace, caption: 'Private breakfast loggia in the morning sun' },
      { url: IMG.cornwallCottage, caption: 'Light-filled conservatory dining corner' },
    ],
    busyOffsets: [[6, 10]],
  },
  {
    hash: 'uhCkkLisbonBelemAtelier0000000000000000000005',
    author: HOST_AGENTS.self,
    title: 'Belém River-View Eco Atelier',
    description:
      'Low-carbon renovated riverfront studio heated by solar thermal panels and finished in Portuguese cork and raw lime plaster. Two minutes from the Tagus promenade, MAAT museum, and riverside cycling path.',
    lat: 38.6979,
    lng: -9.1981,
    max_guests: 2,
    extras: {
      price_currency: 'GBP',
      nightly_price: 96,
      cleaning_fee: 20,
      category: 'Eco-Stay',
      property_type: 'Entire studio',
      bedrooms: 1,
      bathrooms: 1,
      amenities: ['Solar Powered', 'Fast Wi-Fi', 'Dedicated Workspace', 'Bicycles Included', 'River View'],
      cancellation_policy: 'Flexible',
      host_name: 'You',
      neighborhood: 'Belém, Lisbon',
      accepts_holofuel: true,
      nightly_price_hf: 920,
      weekend_multiplier: 1.1,
      discounts: {
        weekly_percent: 12,
        monthly_percent: 24,
        special_offer: {
          label: 'Eco Saver · 12% off',
          percent: 12,
        },
      },
    },
    photos: [
      { url: IMG.ecoCabin, caption: 'Timber-lined eco study and reading chair' },
      { url: IMG.lisbonTerrace, caption: 'Tagus estuary light from the south balcony' },
      { url: IMG.lisbonLoft, caption: 'Airy open-plan living studio' },
      { url: IMG.amsterdamKitchen, caption: 'Compact induction kitchen with local olive oils' },
      { url: IMG.edinburghBedroom, caption: 'Organic linen sleeping alcove' },
    ],
    busyOffsets: [[14, 18]],
  },

  // 2 properties in London
  {
    hash: 'uhCkkLondonShoreditchLoft00000000000000000006',
    author: HOST_AGENTS.clara,
    title: 'Shoreditch Timber Warehouse Loft',
    description:
      'Former Victorian printworks off Redchurch Street transformed into a calm, architectural residence. Exposed Douglas fir beams, honed stone kitchen island, and an acoustics-treated work table for creative sprints.',
    lat: 51.5245,
    lng: -0.0754,
    max_guests: 4,
    extras: {
      price_currency: 'GBP',
      nightly_price: 185,
      cleaning_fee: 45,
      category: 'City Loft',
      property_type: 'Entire loft',
      bedrooms: 2,
      bathrooms: 2,
      amenities: ['Fast Wi-Fi', 'Dedicated Workspace', 'Full Kitchen', 'Washer', 'Espresso Machine'],
      cancellation_policy: 'Moderate',
      host_name: 'Clara Bennett',
      neighborhood: 'Shoreditch, London',
      accepts_holofuel: true,
      nightly_price_hf: 1790,
      weekend_multiplier: 1.2,
      discounts: {
        weekly_percent: 10,
        monthly_percent: 20,
      },
    },
    photos: [
      { url: IMG.amsterdamKitchen, caption: 'Exposed timber beams and bespoke travertine kitchen' },
      { url: IMG.lisbonLoft, caption: 'Bright living area with deep linen seating' },
      { url: IMG.edinburghBedroom, caption: 'Calm guest suite with acoustic glazing' },
      { url: IMG.ecoCabin, caption: 'Dedicated walnut desk and ergonomic seating' },
      { url: IMG.cornwallCottage, caption: 'Dining room suited for six guests' },
    ],
    busyOffsets: [[5, 9]],
  },
  {
    hash: 'uhCkkLondonHampsteadFlat000000000000000000007',
    author: HOST_AGENTS.clara,
    title: 'Hampstead Heath Garden Residence',
    description:
      'Peaceful ground-floor Georgian residence a five-minute stroll from Hampstead Heath ponds. High sash windows, wood-burning hearth, and a secluded walled courtyard garden ideal for families or longer stays.',
    lat: 51.5568,
    lng: -0.1782,
    max_guests: 5,
    extras: {
      price_currency: 'GBP',
      nightly_price: 210,
      cleaning_fee: 50,
      category: 'Family',
      property_type: 'Entire flat',
      bedrooms: 2,
      bathrooms: 2,
      amenities: ['Fast Wi-Fi', 'Fireplace', 'Garden Patio', 'Full Kitchen', 'Washer', 'Crib Available'],
      cancellation_policy: 'Flexible',
      host_name: 'Clara Bennett',
      neighborhood: 'Hampstead, London',
      accepts_holofuel: false,
      weekend_multiplier: 1.15,
      discounts: {
        weekly_percent: 12,
        monthly_percent: 22,
      },
    },
    photos: [
      { url: IMG.edinburghBedroom, caption: 'Georgian principal bedroom with original working shutters' },
      { url: IMG.cornwallCottage, caption: 'Sunroom dining table overlooking the garden' },
      { url: IMG.amsterdamKitchen, caption: 'Well-equipped cook’s kitchen with range oven' },
      { url: IMG.ecoCabin, caption: 'Fireside reading corner' },
      { url: IMG.lisbonLoft, caption: 'South-facing drawing room' },
    ],
    busyOffsets: [[11, 14]],
  },

  // 2 properties in Edinburgh
  {
    hash: 'uhCkkEdinburghNewTown000000000000000000000008',
    author: HOST_AGENTS.callum,
    title: 'New Town Georgian Stone Apartment',
    description:
      'Grade-A listed first-floor drawing-room flat in Edinburgh’s UNESCO New Town. Twelve-foot corniced ceilings, working timber shutters, cast-iron fireplace, and spire views across the Firth of Forth.',
    lat: 55.9565,
    lng: -3.1972,
    max_guests: 4,
    extras: {
      price_currency: 'GBP',
      nightly_price: 152,
      cleaning_fee: 35,
      category: 'Unique',
      property_type: 'Entire apartment',
      bedrooms: 2,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi', 'Fireplace', 'Full Kitchen', 'Washer', 'Dedicated Workspace'],
      cancellation_policy: 'Flexible',
      host_name: 'Callum Reid',
      neighborhood: 'New Town, Edinburgh',
      accepts_holofuel: false,
      weekend_multiplier: 1.16,
      discounts: {
        weekly_percent: 10,
        monthly_percent: 20,
        special_offer: {
          label: 'Winter Escape · 12% off',
          percent: 12,
        },
      },
    },
    photos: [
      { url: IMG.edinburghBedroom, caption: 'Soaring Georgian bedroom looking toward Old Town spires' },
      { url: IMG.amsterdamKitchen, caption: 'Restored kitchen with hand-glazed tile splashback' },
      { url: IMG.ecoCabin, caption: 'Quiet study desk overlooking the stone streetscape' },
      { url: IMG.lisbonLoft, caption: 'Sunlit sitting room with original floorboards' },
      { url: IMG.cornwallCottage, caption: 'Oak dining table for slow Scottish breakfasts' },
    ],
    busyOffsets: [[3, 6]],
  },
  {
    hash: 'uhCkkEdinburghPentlandCabin000000000000000009',
    author: HOST_AGENTS.callum,
    title: 'Pentland Hills Cedar Eco-Retreat',
    description:
      'Off-grid architectural cedar and dry-stone cabin tucked along the northern edge of the Pentland Hills, twenty minutes from central Edinburgh. Wood stove, panoramic heather views, and Starlink fibre-speed connectivity.',
    lat: 55.8752,
    lng: -3.2416,
    max_guests: 2,
    extras: {
      price_currency: 'GBP',
      nightly_price: 138,
      cleaning_fee: 25,
      category: 'Eco-Stay',
      property_type: 'Entire cabin',
      bedrooms: 1,
      bathrooms: 1,
      amenities: ['Solar Powered', 'Fireplace', 'Fast Wi-Fi', 'Dedicated Workspace', 'Free Parking'],
      cancellation_policy: 'Flexible',
      host_name: 'Callum Reid',
      neighborhood: 'Pentland Hills, Edinburgh',
      accepts_holofuel: true,
      nightly_price_hf: 1320,
      weekend_multiplier: 1.15,
      discounts: {
        weekly_percent: 10,
        monthly_percent: 25,
      },
    },
    photos: [
      { url: IMG.ecoCabin, caption: 'Floor-to-ceiling hill views beside the walnut work desk' },
      { url: IMG.edinburghBedroom, caption: 'Warm woollen throws and deep restorative bedding' },
      { url: IMG.cornwallCottage, caption: 'Natural stone hearth and dining space' },
      { url: IMG.amsterdamKitchen, caption: 'Artisanal timber kitchen stocked with local roasts' },
      { url: IMG.lisbonLoft, caption: 'Quiet lounge corner after hill walks' },
    ],
    busyOffsets: [[15, 19]],
  },

  // 2 properties in Cornwall
  {
    hash: 'uhCkkCornwallStIvesCottage0000000000000000010',
    author: HOST_AGENTS.freya,
    title: 'St Ives Atlantic Stone Cottage',
    description:
      'Renovated 1840s granite fisherman’s cottage suspended directly above Porthmeor beach. Full-width steel-framed glazing opens onto turquoise Atlantic swells, paired with lime-washed beams and a crackling wood stove.',
    lat: 50.2146,
    lng: -5.4832,
    max_guests: 6,
    extras: {
      price_currency: 'GBP',
      nightly_price: 174,
      cleaning_fee: 40,
      category: 'Coastal',
      property_type: 'Entire cottage',
      bedrooms: 3,
      bathrooms: 2,
      amenities: ['Ocean View', 'Fireplace', 'Fast Wi-Fi', 'Full Kitchen', 'Washer', 'Free Parking'],
      cancellation_policy: 'Moderate',
      host_name: 'Freya Trevithick',
      neighborhood: 'St Ives, Cornwall',
      accepts_holofuel: false,
      weekend_multiplier: 1.18,
      discounts: {
        weekly_percent: 10,
        monthly_percent: 20,
      },
    },
    photos: [
      { url: IMG.cornwallCottage, caption: 'Panoramic Atlantic views from the granite dining room' },
      { url: IMG.edinburghBedroom, caption: 'Sea-breeze primary bedroom in natural linen' },
      { url: IMG.ecoCabin, caption: 'Fireside bouclé reading chair after coastal walks' },
      { url: IMG.amsterdamKitchen, caption: 'Pale oak kitchen ready for fresh catch dinners' },
      { url: IMG.lisbonLoft, caption: 'Bright living room for stormy afternoon reading' },
    ],
    busyOffsets: [
      [7, 11],
      [22, 26],
    ],
  },
  {
    hash: 'uhCkkCornwallRoselandBarn00000000000000000011',
    author: HOST_AGENTS.freya,
    title: 'Roseland Peninsula Meadow Barn',
    description:
      'Secluded stone barn conversion set in four acres of coastal wildflower meadow above St Mawes. Combines deep countryside stillness with a 10-minute walk down to sheltered turquoise swimming coves.',
    lat: 50.1631,
    lng: -5.0124,
    max_guests: 4,
    extras: {
      price_currency: 'GBP',
      nightly_price: 146,
      cleaning_fee: 35,
      category: 'Countryside',
      property_type: 'Entire barn',
      bedrooms: 2,
      bathrooms: 2,
      amenities: ['Ocean View', 'Fireplace', 'Garden Patio', 'Full Kitchen', 'Free Parking', 'Fast Wi-Fi'],
      cancellation_policy: 'Flexible',
      host_name: 'Freya Trevithick',
      neighborhood: 'Roseland, Cornwall',
      accepts_holofuel: false,
      weekend_multiplier: 1.12,
      discounts: {
        weekly_percent: 10,
      },
    },
    photos: [
      { url: IMG.ecoCabin, caption: 'Cedar and granite study looking out over misty green hills' },
      { url: IMG.cornwallCottage, caption: 'Whitewashed rafters and oak gathering table' },
      { url: IMG.edinburghBedroom, caption: 'Quiet meadow-facing master suite' },
      { url: IMG.amsterdamKitchen, caption: 'Handmade ceramic tile kitchen and breakfast bar' },
      { url: IMG.lisbonLoft, caption: 'Sunlit lounge with raw woven textiles' },
    ],
    busyOffsets: [[13, 17]],
  },

  // 2 properties in Barcelona
  {
    hash: 'uhCkkBarcelonaEixample00000000000000000000012',
    author: HOST_AGENTS.jordi,
    title: 'Eixample Modernista Sun Terrace',
    description:
      'Restored hydraulic-tile residence in Dreta de l’Eixample opening onto a lush interior-courtyard gallery and sunlit private terrace. Thoughtfully quiet yet minutes from Passeig de Gràcia and independent bakeries.',
    lat: 41.3924,
    lng: 2.1649,
    max_guests: 4,
    extras: {
      price_currency: 'GBP',
      nightly_price: 142,
      cleaning_fee: 32,
      category: 'City Loft',
      property_type: 'Entire apartment',
      bedrooms: 2,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi', 'Terrace', 'Air Conditioning', 'Full Kitchen', 'Elevator', 'Washer'],
      cancellation_policy: 'Moderate',
      host_name: 'Jordi Puig',
      neighborhood: 'Eixample, Barcelona',
      accepts_holofuel: false,
      weekend_multiplier: 1.15,
      discounts: {
        weekly_percent: 10,
        monthly_percent: 20,
      },
    },
    photos: [
      { url: IMG.lisbonLoft, caption: 'Vaulted ceilings and tall shuttered Mediterranean doors' },
      { url: IMG.lisbonTerrace, caption: 'Private rooftop table for late Catalan dinners' },
      { url: IMG.amsterdamKitchen, caption: 'Minimalist stone kitchen island' },
      { url: IMG.edinburghBedroom, caption: 'Quiet courtyard-facing double bedroom' },
      { url: IMG.ecoCabin, caption: 'Focused work corner with natural light' },
    ],
    busyOffsets: [[5, 8]],
  },
  {
    hash: 'uhCkkBarcelonaPoblenou00000000000000000000013',
    author: HOST_AGENTS.jordi,
    title: 'Poblenou Sea-Breeze Work Loft',
    description:
      'Converted textile-mill loft four blocks from Bogatell Beach, curated for designers and remote teams. Dual ergonomic desks, 1 Gbps symmetrical fibre, open kitchen, and breezy morning walks to the Mediterranean.',
    lat: 41.4019,
    lng: 2.2036,
    max_guests: 3,
    extras: {
      price_currency: 'GBP',
      nightly_price: 129,
      cleaning_fee: 28,
      category: 'Remote Work',
      property_type: 'Entire loft',
      bedrooms: 1,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi', 'Dedicated Workspace', 'Air Conditioning', 'Full Kitchen', 'Bicycles Included'],
      cancellation_policy: 'Flexible',
      host_name: 'Jordi Puig',
      neighborhood: 'Poblenou, Barcelona',
      accepts_holofuel: true,
      // Intentionally omitted nightly_price_hf to test indicative `est.` HF pricing
      weekend_multiplier: 1.12,
      discounts: {
        weekly_percent: 15,
        monthly_percent: 28,
        special_offer: {
          label: 'Remote Sprint · 15% off',
          percent: 15,
        },
      },
    },
    photos: [
      { url: IMG.ecoCabin, caption: 'Dedicated walnut workstation with abundant daylight' },
      { url: IMG.cornwallCottage, caption: 'Airy open living and dining studio near the sea' },
      { url: IMG.amsterdamKitchen, caption: 'Full kitchen stocked with specialty coffee gear' },
      { url: IMG.lisbonLoft, caption: 'Relaxed linen sofa zone for evening unwinding' },
      { url: IMG.edinburghBedroom, caption: 'Calm minimalist bedroom retreat' },
    ],
    busyOffsets: [[10, 12]],
  },

  // 1 property in Amsterdam
  {
    hash: 'uhCkkAmsterdamJordaan000000000000000000000014',
    author: HOST_AGENTS.sanne,
    title: 'Jordaan Heritage Canal House',
    description:
      '17th-century monumental canal residence along a quiet tree-lined gracht in the Jordaan. Three tall mullioned windows frame passing boats, paired with exposed oak ceiling beams and a bespoke travertine kitchen.',
    lat: 52.3748,
    lng: 4.8832,
    max_guests: 4,
    extras: {
      price_currency: 'GBP',
      nightly_price: 192,
      cleaning_fee: 42,
      category: 'Unique',
      property_type: 'Entire canal apartment',
      bedrooms: 2,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi', 'Full Kitchen', 'Bicycles Included', 'Washer', 'Espresso Machine', 'River View'],
      cancellation_policy: 'Strict',
      host_name: 'Sanne van Dijk',
      neighborhood: 'Jordaan, Amsterdam',
      accepts_holofuel: true,
      nightly_price_hf: 1840,
      weekend_multiplier: 1.2,
      discounts: {
        weekly_percent: 8,
        monthly_percent: 18,
      },
    },
    photos: [
      { url: IMG.amsterdamKitchen, caption: 'Three mullioned canal windows overlooking the Jordaan gracht' },
      { url: IMG.edinburghBedroom, caption: 'Quiet rear bedroom overlooking secret canal gardens' },
      { url: IMG.lisbonLoft, caption: 'Warm sitting room with oak floorboards' },
      { url: IMG.ecoCabin, caption: 'Reading armchair and writing desk' },
      { url: IMG.cornwallCottage, caption: 'Dining room suited for evening gatherings' },
    ],
    busyOffsets: [[3, 7]],
  },
{ hash: "uhCkkSofGordesMas0000000000000000000000101", author: HOST_AGENTS.inês, title: "Mas des Cigales with Luberon Views", description: "A restored stone farmhouse below Gordes, set among vines and olive trees. Long lunches by the pool, cool tiled rooms for the afternoon, and the whole Luberon valley laid out in front of you at sunset.", lat: 43.9056, lng: 5.211, max_guests: 8, extras: { price_currency: 'EUR', nightly_price: 245, cleaning_fee: 80, category: "Countryside", property_type: "Entire farmhouse", bedrooms: 4, bathrooms: 3, amenities: ["Pool", "Valley View", "Garden Patio", "Full Kitchen", "Fast Wi-Fi", "Free Parking", "Air Conditioning"], cancellation_policy: "Flexible", host_name: "Inès Laurent", neighborhood: "Luberon, Gordes, France", accepts_holofuel: false, weekend_multiplier: 1.1, discounts: { weekly_percent: 10 } }, photos: [{ url: "/src/assets/images/sof_pool.jpg", caption: "The pool terrace, looking across the valley" },{ url: "/src/assets/images/sof_mas.jpg", caption: "The farmhouse behind its own vines" },{ url: "/src/assets/images/sof_gordes.jpg", caption: "Gordes, ten minutes up the hill" },{ url: IMG.amsterdamKitchen, caption: "Open kitchen under old oak beams" },{ url: IMG.edinburghBedroom, caption: "Main bedroom in washed linen" }], busyOffsets: [[3, 6]] },
{ hash: "uhCkkSofVillefranche000000000000000000000102", author: HOST_AGENTS.mateo, title: "Villa Azur above Villefranche Bay", description: "A bright hillside villa with the whole bay of Villefranche below. Walk down to the beach in the morning and watch the boats come in from the terrace at night.", lat: 43.707, lng: 7.318, max_guests: 6, extras: { price_currency: 'EUR', nightly_price: 290, cleaning_fee: 90, category: "Coastal", property_type: "Entire villa", bedrooms: 3, bathrooms: 2, amenities: ["Ocean View", "Terrace", "Full Kitchen", "Fast Wi-Fi", "Air Conditioning"], cancellation_policy: "Moderate", host_name: "Mathieu Roux", neighborhood: "Villefranche-sur-Mer, France", accepts_holofuel: false, weekend_multiplier: 1.1, discounts: { weekly_percent: 10 } }, photos: [{ url: "/src/assets/images/sof_villefranche.jpg", caption: "The bay from the villa's road" },{ url: "/src/assets/images/sof_capferrat.jpg", caption: "Cap Ferrat from the air" },{ url: IMG.lisbonLoft, caption: "Living room with arched windows" },{ url: IMG.lisbonTerrace, caption: "Breakfast terrace at golden hour" },{ url: IMG.edinburghBedroom, caption: "Main bedroom in washed linen" }], busyOffsets: [[5, 8]] },
{ hash: "uhCkkSofCassis00000000000000000000000000103", author: HOST_AGENTS.sanne, title: "Calanques Hideaway in Cassis", description: "A quiet harbour hideaway a short boat ride from En-Vau. Swim before breakfast, then walk the white cliffs.", lat: 43.214, lng: 5.539, max_guests: 4, extras: { price_currency: 'EUR', nightly_price: 178, cleaning_fee: 50, category: "Coastal", property_type: "Entire apartment", bedrooms: 2, bathrooms: 1, amenities: ["Ocean View", "Balcony", "Full Kitchen", "Fast Wi-Fi"], cancellation_policy: "Flexible", host_name: "Sanne de Vries", neighborhood: "Cassis, France", accepts_holofuel: false, weekend_multiplier: 1.1, discounts: { weekly_percent: 10 } }, photos: [{ url: "/src/assets/images/sof_envau.jpg", caption: "En-Vau, a short boat ride away" },{ url: "/src/assets/images/sof_envau2.jpg", caption: "The cliff path above the cove" },{ url: "/src/assets/images/sof_cassis.jpg", caption: "Cassis" },{ url: IMG.lisbonLoft, caption: "Living room with arched windows" },{ url: IMG.edinburghBedroom, caption: "Main bedroom in washed linen" }], busyOffsets: [[9, 12]] },
{ hash: "uhCkkSofValensole000000000000000000000000104", author: HOST_AGENTS.clara, title: "Lavender Farmhouse on the Plateau", description: "A slow, simple farmhouse on the Valensole plateau, with lavender to the horizon in early summer.", lat: 43.837, lng: 5.985, max_guests: 5, extras: { price_currency: 'EUR', nightly_price: 156, cleaning_fee: 45, category: "Countryside", property_type: "Entire farmhouse", bedrooms: 3, bathrooms: 2, amenities: ["Garden Patio", "Full Kitchen", "Free Parking", "Fast Wi-Fi"], cancellation_policy: "Flexible", host_name: "Clara Bennett", neighborhood: "Valensole, France", accepts_holofuel: false, weekend_multiplier: 1.1, discounts: { weekly_percent: 10 } }, photos: [{ url: "/src/assets/images/sof_lavender.jpg", caption: "Lavender rows from the garden gate" },{ url: "/src/assets/images/sof_cabanon.jpg", caption: "A stone cabanon in the lavender" }, { url: "/src/assets/images/sof_lavender2.jpg", caption: "Early July on the plateau" },{ url: IMG.amsterdamKitchen, caption: "Open kitchen under old oak beams" },{ url: IMG.edinburghBedroom, caption: "Main bedroom in washed linen" },{ url: IMG.lisbonLoft, caption: "Living room with arched windows" }], busyOffsets: [[6, 9]] },
{ hash: "uhCkkSofMenton00000000000000000000000000105", author: HOST_AGENTS.mateo, title: "Pastel Old Town Apartment in Menton", description: "A sunny top-floor apartment in Menton's old town, two minutes from the beach and the lemon market.", lat: 43.7765, lng: 7.505, max_guests: 4, extras: { price_currency: 'EUR', nightly_price: 165, cleaning_fee: 45, category: "City Loft", property_type: "Entire apartment", bedrooms: 2, bathrooms: 1, amenities: ["Ocean View", "Balcony", "Full Kitchen", "Fast Wi-Fi", "Air Conditioning"], cancellation_policy: "Flexible", host_name: "Mathieu Roux", neighborhood: "Menton, France", accepts_holofuel: false, weekend_multiplier: 1.1, discounts: { weekly_percent: 10 } }, photos: [{ url: "/src/assets/images/sof_menton.jpg", caption: "Menton's old town from the water" },{ url: IMG.lisbonTerrace, caption: "Breakfast terrace at golden hour" },{ url: IMG.lisbonLoft, caption: "Living room with arched windows" },{ url: IMG.edinburghBedroom, caption: "Main bedroom in washed linen" }], busyOffsets: [[7, 10]] },
{ hash: "uhCkkSofEze0000000000000000000000000000106", author: HOST_AGENTS.sanne, title: "Hilltop Stone House in Èze", description: "A small stone house in the medieval village of Èze, high above the sea between Nice and Monaco.", lat: 43.728, lng: 7.362, max_guests: 3, extras: { price_currency: 'EUR', nightly_price: 210, cleaning_fee: 60, category: "Unique", property_type: "Entire house", bedrooms: 2, bathrooms: 1, amenities: ["Ocean View", "Terrace", "Full Kitchen", "Fast Wi-Fi"], cancellation_policy: "Moderate", host_name: "Sanne de Vries", neighborhood: "Èze, France", accepts_holofuel: false, weekend_multiplier: 1.1, discounts: { weekly_percent: 10 } }, photos: [{ url: "/src/assets/images/sof_eze.jpg", caption: "Èze from the Grande Corniche" },{ url: "/src/assets/images/sof_capferrat.jpg", caption: "The coast below" },{ url: IMG.edinburghBedroom, caption: "Main bedroom in washed linen" },{ url: IMG.amsterdamKitchen, caption: "Open kitchen under old oak beams" }], busyOffsets: [[4, 7]] },
];

export function buildInitialSeedState(now: Date = new Date()): PersistedMockState {
  const listings: ListingView[] = [];
  const privateProperties: Record<ActionHash, MockPrivateProperty> = {};
  const nowUs = now.getTime() * 1000;
  const photos: Record<ActionHash, ListingPhoto[]> = {};
  const bookings: BookingView[] = [];
  const reviews: Record<ActionHash, ReviewView[]> = {};

  // Verified host & reviewer Flowsta identity links
  const identityLinks: Record<AgentPubKey, IdentityLink[]> = {
    [HOST_AGENTS.inês]: [
      { action_hash: 'uhCkkIdLinkInes00000000000000000000000001', linked_agent: FLOWSTA_VAULT_AGENTS.inês },
    ],
    [HOST_AGENTS.mateo]: [
      { action_hash: 'uhCkkIdLinkMateo0000000000000000000000002', linked_agent: FLOWSTA_VAULT_AGENTS.mateo },
    ],
    [HOST_AGENTS.clara]: [
      { action_hash: 'uhCkkIdLinkClara0000000000000000000000003', linked_agent: FLOWSTA_VAULT_AGENTS.clara },
    ],
    [HOST_AGENTS.callum]: [
      { action_hash: 'uhCkkIdLinkCallum000000000000000000000004', linked_agent: FLOWSTA_VAULT_AGENTS.callum },
    ],
    [HOST_AGENTS.sanne]: [
      { action_hash: 'uhCkkIdLinkSanne0000000000000000000000005', linked_agent: FLOWSTA_VAULT_AGENTS.sanne },
    ],
    // Note: Freya and Jordi are standard unlinked hosts so the "Flowsta-Verified Hosts Only" filter has meaningful contrast,
    // and MY_AGENT_PUBKEY starts unlinked so the user can test linking / simulating Flowsta Vault!
  };

  for (let i = 0; i < SEED_PROPERTIES.length; i++) {
    const def = SEED_PROPERTIES[i];
    const customDayPrices: Record<string, number> = {
      [relativeIsoDate(10, now)]: Math.round(def.extras.nightly_price * 0.9),
      [relativeIsoDate(11, now)]: Math.round(def.extras.nightly_price * 0.9),
      [relativeIsoDate(24, now)]: Math.round(def.extras.nightly_price * 1.25),
      [relativeIsoDate(25, now)]: Math.round(def.extras.nightly_price * 1.25),
    };
    // Only the public area is published; the seeded home's point stays with its host.
    const area = publicLocationEncoding({ lat: def.lat, lng: def.lng });
    const cityGuess = def.extras.neighborhood?.split(',').pop()?.trim() || 'Lisbon';
    const seedPrivate: Record<number, { details: Partial<PrivateDetailsInput>; access?: string; releaseHours?: number }> = {
      0: {
        details: {
          street_address: 'Rua Exemplo da Colina (Demo)',
          property_number: '14',
          unit: 'Top Loft B',
          postcode: '1100-000',
          locality: 'Lisbon',
          country: 'Portugal',
          parking_instructions: 'Public garage 200 m down the hill on Calçada Demo; street bays outside are residents-only.',
          directions: 'From Santa Apolónia station walk 8 minutes up the limestone steps beside the blue tile fountain.',
          arrival_instructions: 'Check-in from 15:00 · Check-out by 11:00. Ring the brass bell marked "Loft B" if arriving before 18:00.',
        },
        access: 'Key collection: Brass key safe beside the courtyard gate\nDoor code: DEMO-7392#\nKey safe code: DEMO-4108\nAdditional access instructions: Lift the latch gently as you turn the deadlock.',
        releaseHours: 48,
      },
      1: {
        details: {
          street_address: 'Travessa Fictícia do Jardim (Demo)',
          property_number: '28',
          unit: '2nd Floor Terrace',
          postcode: '1250-000',
          locality: 'Lisbon',
          country: 'Portugal',
          parking_instructions: 'Paid underground parking at Praça das Flores (4 min walk).',
          directions: 'Take the green metro line to Rato, walk 6 minutes south past the botanical garden gate.',
          arrival_instructions: 'Self check-in from 15:00 · Check-out by 11:00. Enter through the green timber courtyard door.',
        },
        access: 'Key collection: Recessed smart keypad on the left door frame\nDoor code: DEMO-5824*\nKey safe code: DEMO-1904\nAdditional access instructions: Press * after the code to engage the handle.',
        releaseHours: 48,
      },
    };
    const customSeed = seedPrivate[i];
    privateProperties[def.hash] = {
      host: def.author,
      public_cell: area.h3_cell,
      exact_location: { lat: def.lat, lng: def.lng },
      details: {
        ...EMPTY_PRIVATE_DETAILS,
        locality: cityGuess,
        ...(customSeed?.details ?? {}),
      },
      version: 1,
      materialVersion: 1,
      changes: [],
      updated_at: nowUs,
      access: customSeed?.access
        ? {
            access_instructions: customSeed.access,
            release_hours_before_check_in: customSeed.releaseHours ?? 48,
            updated_at: nowUs,
          }
        : null,
    };
    const listing: Listing = {
      title: def.title,
      description: def.description,
      location: area.public_centre,
      geohash: area.geohash,
      h3_cell: area.h3_cell,
      public_area_resolution: area.public_area_resolution,
      max_guests: def.max_guests,
      status: 'Active',
      extras: {
        ...def.extras,
        custom_day_prices: {
          ...customDayPrices,
          ...(def.extras.custom_day_prices ?? {}),
        },
      },
    };
    const createdUs = nowUs - (60 - i * 3) * 86_400_000 * 1000;
    listings.push({
      listing_hash: def.hash,
      record: makeRecord(def.hash, def.author, createdUs, listing),
      listing,
    });

    const seedCategoryForUrl = (url: string): PhotoCategory => {
      if (url === IMG.cornwallCottage) return 'Exterior';
 if (url.includes('sof_mas')) return 'Exterior'; if (url.includes('sof_pool')) return 'Amenities'; if (url.includes('sof_')) return 'Exterior';
      if (url === IMG.lisbonLoft) return 'Living room';
      if (url === IMG.lisbonTerrace) return 'Balcony';
      if (url === IMG.edinburghBedroom) return 'Bedroom';
      if (url === IMG.amsterdamKitchen) return 'Kitchen';
      if (url === IMG.ecoCabin) return 'Workspace';
      return 'Other';
    };

    photos[def.hash] = def.photos.map((p, idx) => ({
      listing_hash: def.hash,
      storage_url: p.url,
      content_hash: `seed_sha256_${i}_${idx}`,
      caption: p.caption,
      sort_order: idx,
      is_cover: idx === 0,
      category: seedCategoryForUrl(p.url),
    }));

    // Create accepted background bookings to represent real DHT busy_ranges
    def.busyOffsets.forEach(([startOff, endOff], bIdx) => {
      const reqHash = `uhCkkBusyReq_${i}_${bIdx}`;
      const resHash = `uhCkkBusyRes_${i}_${bIdx}`;
      const req: BookingRequest = {
        listing_hash: def.hash,
        check_in: isoDateToUnixUs(relativeIsoDate(startOff, now)),
        check_out: isoDateToUnixUs(relativeIsoDate(endOff, now)),
        guests: Math.min(2, def.max_guests),
        message: '',
      };
      const res: BookingResponse = {
        request_hash: reqHash,
        decision: 'Accepted',
        note: '',
      };
      bookings.push({
        request_hash: reqHash,
        request_record: makeRecord(reqHash, 'uhCAkOtherPeerGuest000000000000000000000000', createdUs + 1000, req),
        request: req,
        response_hash: resHash,
        response: res,
      });
    });
  }

  // 3 sample Guest bookings for MY_AGENT_PUBKEY (Accepted, Pending, Declined)
  const acceptedGuestReqHash = 'uhCkkMyTripAccepted000000000000000000000001';
  const acceptedGuestResHash = 'uhCkkMyTripAcceptedRes000000000000000000001';
  const acceptedGuestReq: BookingRequest = {
    listing_hash: SEED_PROPERTIES[1].hash, // Príncipe Real Botanical Terrace
    check_in: isoDateToUnixUs(relativeIsoDate(-10, now)),
    check_out: isoDateToUnixUs(relativeIsoDate(-6, now)),
    guests: 2,
    message: '',
  };
  bookings.push({
    request_hash: acceptedGuestReqHash,
    request_record: makeRecord(acceptedGuestReqHash, MY_AGENT_PUBKEY, nowUs - 14 * 86_400_000 * 1000, acceptedGuestReq),
    request: acceptedGuestReq,
    response_hash: acceptedGuestResHash,
    response: {
      request_hash: acceptedGuestReqHash,
      decision: 'Accepted',
      note: '',
    },
  });

  const pendingGuestReqHash = 'uhCkkMyTripPending0000000000000000000000002';
  const pendingGuestReq: BookingRequest = {
    listing_hash: SEED_PROPERTIES[9].hash, // St Ives Atlantic Stone Cottage
    check_in: isoDateToUnixUs(relativeIsoDate(28, now)),
    check_out: isoDateToUnixUs(relativeIsoDate(32, now)),
    guests: 3,
    message: '',
  };
  bookings.push({
    request_hash: pendingGuestReqHash,
    request_record: makeRecord(pendingGuestReqHash, MY_AGENT_PUBKEY, nowUs - 6 * 3600_000 * 1000, pendingGuestReq),
    request: pendingGuestReq,
    response_hash: null,
    response: null,
  });

  const declinedGuestReqHash = 'uhCkkMyTripDeclined000000000000000000000003';
  const declinedGuestResHash = 'uhCkkMyTripDeclinedRes000000000000000000003';
  const declinedGuestReq: BookingRequest = {
    listing_hash: SEED_PROPERTIES[13].hash, // Jordaan Heritage Canal House
    check_in: isoDateToUnixUs(relativeIsoDate(4, now)),
    check_out: isoDateToUnixUs(relativeIsoDate(7, now)),
    guests: 2,
    message: '',
  };
  bookings.push({
    request_hash: declinedGuestReqHash,
    request_record: makeRecord(declinedGuestReqHash, MY_AGENT_PUBKEY, nowUs - 3 * 86_400_000 * 1000, declinedGuestReq),
    request: declinedGuestReq,
    response_hash: declinedGuestResHash,
    response: {
      request_hash: declinedGuestReqHash,
      decision: 'Declined',
      note: '',
    },
  });

  // 2 Incoming Pending requests on the user's own hosted Lisbon listings (for Host Dashboard Inbox!)
  const incomingCleanReqHash = 'uhCkkHostInboxClean000000000000000000000001';
  const incomingCleanReq: BookingRequest = {
    listing_hash: SEED_PROPERTIES[0].hash, // Sunlit Alfama Limestone Loft (hosted by self)
    check_in: isoDateToUnixUs(relativeIsoDate(10, now)),
    check_out: isoDateToUnixUs(relativeIsoDate(14, now)),
    guests: 2,
    message: '',
  };
  bookings.push({
    request_hash: incomingCleanReqHash,
    request_record: makeRecord(
      incomingCleanReqHash,
      'uhCAkGuestElena00000000000000000000000000001',
      nowUs - 4 * 3600_000 * 1000,
      incomingCleanReq,
    ),
    request: incomingCleanReq,
    response_hash: null,
    response: null,
  });

  const incomingConflictReqHash = 'uhCkkHostInboxConflict000000000000000000002';
  const incomingConflictReq: BookingRequest = {
    listing_hash: SEED_PROPERTIES[0].hash, // Sunlit Alfama Limestone Loft (overlaps [4, 8] busy range!)
    check_in: isoDateToUnixUs(relativeIsoDate(6, now)),
    check_out: isoDateToUnixUs(relativeIsoDate(9, now)),
    guests: 3,
    message: '',
  };
  bookings.push({
    request_hash: incomingConflictReqHash,
    request_record: makeRecord(
      incomingConflictReqHash,
      'uhCAkGuestTomas00000000000000000000000000002',
      nowUs - 2 * 3600_000 * 1000,
      incomingConflictReq,
    ),
    request: incomingConflictReq,
    response_hash: null,
    response: null,
  });

  // Seed realistic reviews mixing Flowsta-verified and standard reviewers
  const seedReviewMap: Record<ActionHash, ReviewView[]> = {
    [SEED_PROPERTIES[0].hash]: [
      {
        review_hash: 'uhCkkRev01',
        review: {
          booking_request_hash: 'uhCkkPastReq01',
          booking_response_hash: 'uhCkkPastRes01',
          rating: 5,
          text: 'Morning light through those arched windows is unforgettable. Zero corporate fee bloat and direct, thoughtful communication.',
          identity_link_hash: 'uhCkkIdLinkElena',
        },
        reviewer: 'uhCAkReviewerElena00000000000000000000000001',
        created_at: nowUs - 22 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerElena,
      },
      {
        review_hash: 'uhCkkRev02',
        review: {
          booking_request_hash: 'uhCkkPastReq02',
          booking_response_hash: 'uhCkkPastRes02',
          rating: 5,
          text: 'Spotless terracotta floors, quiet at night despite being right in Alfama, and fibre internet held up for video calls all week.',
          identity_link_hash: null,
        },
        reviewer: 'uhCAkReviewerLiam000000000000000000000000002',
        created_at: nowUs - 45 * 86_400_000 * 1000,
        flowsta_identity: null,
      },
      {
        review_hash: 'uhCkkRev03',
        review: {
          booking_request_hash: 'uhCkkPastReq03',
          booking_response_hash: 'uhCkkPastRes03',
          rating: 5,
          text: 'Loved having direct P2P confirmation straight from the host.',
          identity_link_hash: 'uhCkkIdLinkTomas',
        },
        reviewer: 'uhCAkReviewerTomas00000000000000000000000003',
        created_at: nowUs - 68 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerTomas,
      },
    ],
    [SEED_PROPERTIES[1].hash]: [
      {
        review_hash: 'uhCkkRev04',
        review: {
          booking_request_hash: 'uhCkkPastReq04',
          booking_response_hash: 'uhCkkPastRes04',
          rating: 5,
          text: 'Inês has an extraordinary eye for detail. Watching sunset over the Tagus with bougainvillea all around was magic.',
          identity_link_hash: 'uhCkkIdLinkNadia',
        },
        reviewer: 'uhCAkReviewerNadia00000000000000000000000004',
        created_at: nowUs - 19 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerNadia,
      },
      {
        review_hash: 'uhCkkRev05',
        review: {
          booking_request_hash: 'uhCkkPastReq05',
          booking_response_hash: 'uhCkkPastRes05',
          rating: 4,
          text: 'Wonderful neighborhood and spotless apartment. Stairs up to the terrace keep you fit after pastéis de nata!',
          identity_link_hash: null,
        },
        reviewer: 'uhCAkReviewerOwen000000000000000000000000005',
        created_at: nowUs - 34 * 86_400_000 * 1000,
        flowsta_identity: null,
      },
    ],
    [SEED_PROPERTIES[2].hash]: [
      {
        review_hash: 'uhCkkRev06',
        review: {
          booking_request_hash: 'uhCkkPastReq06',
          booking_response_hash: 'uhCkkPastRes06',
          rating: 5,
          text: 'Best remote work setup I have ever stayed in — whisper-quiet shutters and reliable gigabit Wi-Fi right in Chiado.',
          identity_link_hash: 'uhCkkIdLinkElena',
        },
        reviewer: 'uhCAkReviewerElena00000000000000000000000001',
        created_at: nowUs - 27 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerElena,
      },
    ],
    [SEED_PROPERTIES[3].hash]: [
      {
        review_hash: 'uhCkkRev07',
        review: {
          booking_request_hash: 'uhCkkPastReq07',
          booking_response_hash: 'uhCkkPastRes07',
          rating: 5,
          text: 'Ideal for travelling with kids — Estrela park right across the street and a kitchen you actually want to cook in.',
          identity_link_hash: 'uhCkkIdLinkTomas',
        },
        reviewer: 'uhCAkReviewerTomas00000000000000000000000003',
        created_at: nowUs - 40 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerTomas,
      },
    ],
    [SEED_PROPERTIES[5].hash]: [
      {
        review_hash: 'uhCkkRev08',
        review: {
          booking_request_hash: 'uhCkkPastReq08',
          booking_response_hash: 'uhCkkPastRes08',
          rating: 5,
          text: 'Architectural calm right in East London. Clara is a verified host and responded within minutes.',
          identity_link_hash: 'uhCkkIdLinkNadia',
        },
        reviewer: 'uhCAkReviewerNadia00000000000000000000000004',
        created_at: nowUs - 16 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerNadia,
      },
    ],
    [SEED_PROPERTIES[7].hash]: [
      {
        review_hash: 'uhCkkRev09',
        review: {
          booking_request_hash: 'uhCkkPastReq09',
          booking_response_hash: 'uhCkkPastRes09',
          rating: 5,
          text: 'Georgian proportions and silence in the heart of New Town. Everything matched the photos down to the linen bedding.',
          identity_link_hash: 'uhCkkIdLinkElena',
        },
        reviewer: 'uhCAkReviewerElena00000000000000000000000001',
        created_at: nowUs - 30 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerElena,
      },
    ],
    [SEED_PROPERTIES[9].hash]: [
      {
        review_hash: 'uhCkkRev10',
        review: {
          booking_request_hash: 'uhCkkPastReq10',
          booking_response_hash: 'uhCkkPastRes10',
          rating: 5,
          text: 'Waking up to Atlantic waves through that huge picture window was pure restoration. Highly recommend.',
          identity_link_hash: null,
        },
        reviewer: 'uhCAkReviewerHannah0000000000000000000000006',
        created_at: nowUs - 25 * 86_400_000 * 1000,
        flowsta_identity: null,
      },
    ],
    [SEED_PROPERTIES[11].hash]: [
      {
        review_hash: 'uhCkkRev11',
        review: {
          booking_request_hash: 'uhCkkPastReq11',
          booking_response_hash: 'uhCkkPastRes11',
          rating: 4,
          text: 'Airy Modernista details and a sunny terrace. Very smooth peer-to-peer booking experience.',
          identity_link_hash: 'uhCkkIdLinkTomas',
        },
        reviewer: 'uhCAkReviewerTomas00000000000000000000000003',
        created_at: nowUs - 21 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerTomas,
      },
    ],
    [SEED_PROPERTIES[13].hash]: [
      {
        review_hash: 'uhCkkRev12',
        review: {
          booking_request_hash: 'uhCkkPastReq12',
          booking_response_hash: 'uhCkkPastRes12',
          rating: 5,
          text: 'Authentic Jordaan canal house with bikes included. Clear pricing felt refreshing.',
          identity_link_hash: 'uhCkkIdLinkNadia',
        },
        reviewer: 'uhCAkReviewerNadia00000000000000000000000004',
        created_at: nowUs - 18 * 86_400_000 * 1000,
        flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerNadia,
      },
    ],
  };

(seedReviewMap['uhCkkSofGordesMas0000000000000000000000101'] ??= []).push({ review_hash: 'uhCkkSofRev0', review: { booking_request_hash: 'uhCkkSofPQ0', booking_response_hash: 'uhCkkSofPS0', rating: 5, text: 'We planned to explore every day and mostly just stayed by the pool. The view at sunset is even better than the photos.', identity_link_hash: 'uhCkkIdLinkElena' }, reviewer: 'uhCAkReviewerElena', created_at: nowUs - 40 * 86_400_000 * 1000, flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerElena });
(seedReviewMap['uhCkkSofGordesMas0000000000000000000000101'] ??= []).push({ review_hash: 'uhCkkSofRev1', review: { booking_request_hash: 'uhCkkSofPQ1', booking_response_hash: 'uhCkkSofPS1', rating: 5, text: 'Spotless house, a kind host, and figs from the garden.', identity_link_hash: 'uhCkkIdLinkTomas' }, reviewer: 'uhCAkReviewerTomas', created_at: nowUs - 57 * 86_400_000 * 1000, flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerTomas });
(seedReviewMap['uhCkkSofVillefranche000000000000000000000102'] ??= []).push({ review_hash: 'uhCkkSofRev2', review: { booking_request_hash: 'uhCkkSofPQ2', booking_response_hash: 'uhCkkSofPS2', rating: 5, text: 'Waking up to that bay every morning was unreal.', identity_link_hash: 'uhCkkIdLinkNadia' }, reviewer: 'uhCAkReviewerNadia', created_at: nowUs - 74 * 86_400_000 * 1000, flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerNadia });
(seedReviewMap['uhCkkSofCassis00000000000000000000000000103'] ??= []).push({ review_hash: 'uhCkkSofRev3', review: { booking_request_hash: 'uhCkkSofPQ3', booking_response_hash: 'uhCkkSofPS3', rating: 5, text: 'Perfect base for the calanques.', identity_link_hash: 'uhCkkIdLinkTomas' }, reviewer: 'uhCAkReviewerTomas', created_at: nowUs - 91 * 86_400_000 * 1000, flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerTomas });
(seedReviewMap['uhCkkSofValensole000000000000000000000000104'] ??= []).push({ review_hash: 'uhCkkSofRev4', review: { booking_request_hash: 'uhCkkSofPQ4', booking_response_hash: 'uhCkkSofPS4', rating: 5, text: 'Peaceful, and the whole house smelled of lavender.', identity_link_hash: 'uhCkkIdLinkElena' }, reviewer: 'uhCAkReviewerElena', created_at: nowUs - 108 * 86_400_000 * 1000, flowsta_identity: FLOWSTA_VAULT_AGENTS.reviewerElena });
  Object.assign(reviews, seedReviewMap);

  const starterTripLists: SavedTripList[] = [
    {
      id: 'trip-lisbon-getaway',
      name: 'Lisbon Getaway',
      datesNote: 'Dec 2026',
      listingHashes: [SEED_PROPERTIES[0].hash, SEED_PROPERTIES[1].hash],
      createdAt: nowUs - 5 * 86_400_000 * 1000,
    },
    {
      id: 'trip-europe-wishlist',
      name: 'Europe Wishlist',
      datesNote: 'Flexible · Spring',
      listingHashes: [SEED_PROPERTIES[7].hash, SEED_PROPERTIES[13].hash],
      createdAt: nowUs - 2 * 86_400_000 * 1000,
    },
  ];

  const unionSaved = Array.from(new Set(starterTripLists.flatMap((l) => l.listingHashes)));

  return {
    version: SEED_STORAGE_VERSION,
    listings,
    photos,
    bookings,
    reviews,
    identityLinks,
    hostBlockedRanges: {},
    savedListingHashes: unionSaved,
    savedTripLists: starterTripLists,
    preferredCurrency: 'EUR',
    privateProperties,
    arrivalAcknowledgements: {},
  };
}

/**
 * Seed messages for the mock's private conversations. Booking free text (request notes, host
 * replies) lives here rather than on the public booking records, as on the real network. The
 * mock holds them in memory only; they are never written to its localStorage state.
 */
export type SeedConversationMessage = {
  request_hash: ActionHash;
  from: 'guest' | 'host';
  kind: 'Text' | 'BookingRequestNote' | 'AcceptanceNote' | 'DeclineNote';
  body: string;
  /** Microseconds before now. */
  ago_us: number;
};

const HOUR_US_SEED = 3_600_000 * 1000;
const DAY_US_SEED = 24 * HOUR_US_SEED;

export const SEED_CONVERSATION_MESSAGES: SeedConversationMessage[] = [
  { request_hash: 'uhCkkMyTripAccepted000000000000000000000001', from: 'guest', kind: 'BookingRequestNote', body: 'Excited for a quiet week working near the Botanical Garden!', ago_us: 14 * DAY_US_SEED },
  { request_hash: 'uhCkkMyTripAccepted000000000000000000000001', from: 'host', kind: 'AcceptanceNote', body: 'Welcome to Lisbon! I left fresh pastéis de nata for your arrival.', ago_us: 13 * DAY_US_SEED },
  { request_hash: 'uhCkkMyTripAccepted000000000000000000000001', from: 'guest', kind: 'Text', body: 'Hi Inês, we land at Humberto Delgado around 2pm. Is self check-in easy from the metro?', ago_us: 12 * DAY_US_SEED },
  { request_hash: 'uhCkkMyTripAccepted000000000000000000000001', from: 'host', kind: 'Text', body: 'Super easy — take the green line to Rato and walk 6 minutes past the garden.', ago_us: 11.8 * DAY_US_SEED },
  { request_hash: 'uhCkkMyTripPending0000000000000000000000002', from: 'guest', kind: 'BookingRequestNote', body: 'Hoping to visit Cornwall for coastal walks and sea swimming.', ago_us: 6 * HOUR_US_SEED },
  { request_hash: 'uhCkkMyTripPending0000000000000000000000002', from: 'guest', kind: 'Text', body: 'Hi Freya, is the wood stove stocked for cooler coastal evenings?', ago_us: 5 * HOUR_US_SEED },
  { request_hash: 'uhCkkMyTripDeclined000000000000000000000003', from: 'guest', kind: 'BookingRequestNote', body: 'Visiting Amsterdam for a design conference.', ago_us: 3 * DAY_US_SEED },
  { request_hash: 'uhCkkMyTripDeclined000000000000000000000003', from: 'host', kind: 'DeclineNote', body: 'So sorry — those canal-side dates were just accepted by an earlier peer request. Happy to host you the following week!', ago_us: 2.9 * DAY_US_SEED },
  { request_hash: 'uhCkkHostInboxClean000000000000000000000001', from: 'guest', kind: 'BookingRequestNote', body: 'Hi! We are two architects visiting Lisbon for four nights and love the lime-washed loft.', ago_us: 4 * HOUR_US_SEED },
  { request_hash: 'uhCkkHostInboxConflict000000000000000000002', from: 'guest', kind: 'BookingRequestNote', body: 'Checking if we could squeeze in a quick weekend stay in Alfama?', ago_us: 2 * HOUR_US_SEED },
];
