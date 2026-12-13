/**
 * The HoloHomes Test pricing oracle (DEMO).
 *
 * ┌─────────────────────────────────────────────────────────────────────────────────────────┐
 * │ DEMO PRICING. HoloFuel is not listed by any public price API, so this oracle prices the  │
 * │ HOT token (CoinGecko id `holotoken`) as a STAND-IN for HoloFuel.                          │
 * │ TODO(release): replace with actual HoloFuel pricing, i.e. the conversion sheets of Holo's │
 * │ HoloFuel network pricing oracle, before any real release.                                 │
 * └─────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * How it uses Unyt: the network's global definition names one agent as `pricing_oracle`, and
 * Unyt's validation accepts a conversion sheet (`ConversionTable`) only from that agent. This
 * module fetches the price off-chain (Node, in the oracle process), sanity-checks it, and
 * publishes it as a sheet. Readers take the newest sheet with `get_latest_conversion_sheet`.
 * Unyt guarantees who published a sheet, not that its price is right.
 *
 * Unyt amounts (`ZFuel`) carry at most 6 decimals and HOT trades around 0.0003 USD, so the exact
 * quote travels in the sheet's `additional_data` (UTF-8 JSON, below). The sheet's `data` map,
 * keyed by unit index, is left empty: the HHT units have no market price (1 HHT-GBP is quoted
 * as 1 GBP, 1 HHT-EUR as 1 EUR, 1 HHT-USD as 1 USD).
 */
import type { UnytClient, B64 } from './transactor.ts';
import { b64, raw, toMicros, fromMicros } from './transactor.ts';

export const DEMO_PRICE_KIND = 'holohomes-demo-price/v1';
export const DEMO_ASSET = 'HOT (stand-in for HoloFuel)';
export const DEMO_SOURCE = 'coingecko:holotoken';
export const DEMO_PRICING_NOTE =
  'DEMO PRICING: HOT price from CoinGecko used as a stand-in for HoloFuel. Must be replaced with actual HoloFuel pricing before release.';

export type DisplayCurrency = 'USD' | 'GBP' | 'EUR';
export const DISPLAY_CURRENCIES: DisplayCurrency[] = ['USD', 'GBP', 'EUR'];

/** One price observation: units of display currency per 1 HOT, as exact decimal strings. */
export interface HotPrices {
  prices: Record<DisplayCurrency, string>;
  /** Unix seconds when the source last updated the price. */
  sourceUpdatedAt: number;
  source: string;
}

/** What the oracle puts in a sheet's `additional_data`. */
export interface DemoPriceData extends HotPrices {
  kind: typeof DEMO_PRICE_KIND;
  asset: string;
  standInFor: 'HoloFuel';
  fetchedAt: number;
  note: string;
}

// ── Exact decimals ──────────────────────────────────────────────────────────────────────────

const PRICE_PLACES = 18;
const PRICE_SCALE = 10n ** BigInt(PRICE_PLACES);

/** A positive JS number as a plain decimal string (no exponent), at most 18 places, truncated. */
export function decimalFromNumber(n: number): string {
  if (!Number.isFinite(n) || n <= 0) throw new Error(`not a positive price: ${n}`);
  const [mantissa, exp] = n.toExponential(11).split('e');
  const digits = mantissa.replace('.', '').replace(/0+$/, '') || '0';
  const shift = Number(exp) - (digits.length - 1);
  let out: string;
  if (shift >= 0) out = digits + '0'.repeat(shift);
  else {
    const padded = digits.padStart(-shift + 1, '0');
    const cut = padded.length + shift;
    out = `${padded.slice(0, cut)}.${padded.slice(cut)}`;
  }
  const [whole, frac = ''] = out.split('.');
  const trimmed = frac.slice(0, PRICE_PLACES).replace(/0+$/, '');
  if (!trimmed && /^0+$/.test(whole)) throw new Error(`price too small to represent: ${n}`);
  return trimmed ? `${whole.replace(/^0+(?=\d)/, '')}.${trimmed}` : whole.replace(/^0+(?=\d)/, '');
}

/** Decimal string → units of 10^-18 (matches `parse_price` in the HoloHomes integrity zome). */
export function parsePrice(value: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(value);
  if (!m) throw new Error(`not a decimal price: ${value}`);
  return BigInt(m[1] + (m[2] ?? '').padEnd(PRICE_PLACES, '0'));
}

const formatScaled = (v: bigint, places: number) => {
  const s = v.toString().padStart(places + 1, '0');
  const frac = s.slice(-places).replace(/0+$/, '');
  return frac ? `${s.slice(0, -places)}.${frac}` : s.slice(0, -places);
};

/** total / unitPrice, rounded down to 6 places: exactly what the zome stores. */
export function convertTotal(total: string, unitPrice: string): string {
  const unit = parsePrice(unitPrice);
  if (unit <= 0n) throw new Error('price must be positive');
  return fromMicros((toMicros(total) * PRICE_SCALE) / unit);
}

/** b / a to 6 places, for forex rates (display currency per USD), rounded down. */
const ratio6 = (b: string, a: string) => formatScaled((parsePrice(b) * 1_000_000n) / parsePrice(a), 6);

// ── Fetching (oracle process only) ──────────────────────────────────────────────────────────

export interface FetchOptions {
  /** Refuse a price the source has not updated for this long. Default 1 hour. */
  maxAgeSeconds?: number;
  /** Optional CoinGecko demo API key (header x-cg-demo-api-key); the public endpoint works without one. */
  apiKey?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Fetches HOT in USD/GBP/EUR from CoinGecko and refuses anything stale or implausible. */
export async function fetchHotPrices(opts: FetchOptions = {}): Promise<HotPrices> {
  const url =
    'https://api.coingecko.com/api/v3/simple/price?ids=holotoken&vs_currencies=usd,gbp,eur&include_last_updated_at=true&precision=full';
  const res = await (opts.fetchImpl ?? fetch)(url, {
    headers: { accept: 'application/json', ...(opts.apiKey ? { 'x-cg-demo-api-key': opts.apiKey } : {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`CoinGecko answered ${res.status}`);
  const body = (await res.json()) as { holotoken?: Record<string, number> };
  return checkHotPrices(body, opts);
}

/** The sanity checks, separate so they can be tested without the network. */
export function checkHotPrices(body: { holotoken?: Record<string, number> }, opts: FetchOptions = {}): HotPrices {
  const q = body.holotoken;
  if (!q) throw new Error('CoinGecko has no holotoken price');
  const prices = {
    USD: decimalFromNumber(q.usd),
    GBP: decimalFromNumber(q.gbp),
    EUR: decimalFromNumber(q.eur),
  };
  const updated = Number(q.last_updated_at);
  const now = (opts.now ?? Date.now)() / 1000;
  if (!Number.isFinite(updated) || now - updated > (opts.maxAgeSeconds ?? 3600)) {
    throw new Error(`stale price: last updated ${new Date(updated * 1000).toISOString()}`);
  }
  if (updated > now + 300) throw new Error('price dated in the future');
  // The three quotes must agree with each other (currencies move a little, not by half).
  const gbpPerUsd = Number(ratio6(prices.GBP, prices.USD));
  const eurPerUsd = Number(ratio6(prices.EUR, prices.USD));
  if (!(gbpPerUsd > 0.5 && gbpPerUsd < 1.2) || !(eurPerUsd > 0.6 && eurPerUsd < 1.4)) {
    throw new Error(`implausible cross rates GBP/USD ${gbpPerUsd} EUR/USD ${eurPerUsd}`);
  }
  return { prices, sourceUpdatedAt: updated, source: DEMO_SOURCE };
}

// ── Publishing (the oracle agent) ───────────────────────────────────────────────────────────

const NAMES: Record<DisplayCurrency, string> = { USD: 'US Dollar', GBP: 'British Pound', EUR: 'Euro' };

export function buildConversionTable(prices: HotPrices, globalDefinition: B64, fetchedAt = Date.now()) {
  const data: DemoPriceData = {
    kind: DEMO_PRICE_KIND,
    asset: DEMO_ASSET,
    standInFor: 'HoloFuel',
    fetchedAt: Math.floor(fetchedAt / 1000),
    note: DEMO_PRICING_NOTE,
    ...prices,
  };
  return {
    reference_unit: { symbol: 'USD', name: NAMES.USD },
    data: {},
    forex_rates: (['GBP', 'EUR'] as const).map(c => ({ symbol: c, name: NAMES[c], rate: ratio6(prices.prices[c], prices.prices.USD) })),
    additional_data: new TextEncoder().encode(JSON.stringify(data)),
    global_definition: raw(globalDefinition),
  };
}

export async function publishPrices(oracle: UnytClient, prices: HotPrices, globalDefinition: B64): Promise<B64> {
  return b64(await oracle.call<Uint8Array>('create_conversion_table', buildConversionTable(prices, globalDefinition)));
}

/** Fetch → check → publish, forever. A failed fetch publishes nothing; readers keep the last sheet. */
export async function runPriceOracle(
  oracle: UnytClient,
  globalDefinition: B64,
  opts: FetchOptions & { intervalMs?: number; signal?: AbortSignal; log?: (m: string) => void } = {},
) {
  const log = opts.log ?? console.log;
  while (!opts.signal?.aborted) {
    try {
      const prices = await fetchHotPrices(opts);
      const sheet = await publishPrices(oracle, prices, globalDefinition);
      log(`price oracle: 1 HOT = ${prices.prices.GBP} GBP / ${prices.prices.USD} USD (DEMO stand-in for HoloFuel), sheet ${sheet}`);
    } catch (e) {
      log(`price oracle: no new sheet (${String((e as Error)?.message ?? e)}); readers keep the previous one`);
    }
    await new Promise(r => setTimeout(r, opts.intervalMs ?? 5 * 60_000));
  }
}

// ── Reading (any participant) ───────────────────────────────────────────────────────────────

export interface DemoPriceSheet {
  sheet: B64;
  publishedAt: number; // micros
  data: DemoPriceData;
}

/** The newest demo price sheet on the network, or null if there is none (or it isn't ours). */
export async function latestPriceSheet(unyt: UnytClient): Promise<DemoPriceSheet | null> {
  let ext: { hash: unknown; timestamp: number; entry: { additional_data?: Uint8Array | number[] | null } };
  try {
    ext = await unyt.call('get_latest_conversion_sheet', null);
  } catch {
    return null; // "No conversion sheet found"
  }
  const bytes = ext.entry.additional_data;
  if (!bytes) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes))) as DemoPriceData;
    if (data.kind !== DEMO_PRICE_KIND) return null;
    return { sheet: b64(ext.hash as Uint8Array | string), publishedAt: Number(ext.timestamp), data };
  } catch {
    return null;
  }
}

/** The zome's `PriceInput` for a listing priced in `currency`, from a sheet; null if not priceable. */
export function priceInputFor(sheet: DemoPriceSheet, currency: string) {
  if (!DISPLAY_CURRENCIES.includes(currency as DisplayCurrency)) return null;
  return {
    conversion_sheet: sheet.sheet,
    source: sheet.data.source,
    asset: sheet.data.asset,
    display_currency: currency,
    unit_price: sheet.data.prices[currency as DisplayCurrency],
    priced_at: sheet.data.sourceUpdatedAt * 1_000_000,
  };
}
