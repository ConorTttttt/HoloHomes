/**
 * Fetch and check one DEMO price quote from CoinGecko, without starting a network.
 * DEMO: HOT is a stand-in for HoloFuel. TODO(release): replace with actual HoloFuel pricing.
 */
import { convertTotal, DEMO_PRICING_NOTE, fetchHotPrices } from '../lib/price-oracle.ts';

const prices = await fetchHotPrices({ apiKey: process.env.COINGECKO_API_KEY });
console.log(DEMO_PRICING_NOTE);
console.log(JSON.stringify(prices, null, 2));
for (const c of ['GBP', 'EUR', 'USD'] as const) {
  console.log(`205 ${c} ≈ ${convertTotal('205', prices.prices[c])} "HoloFuel" (HOT stand-in)`);
}
