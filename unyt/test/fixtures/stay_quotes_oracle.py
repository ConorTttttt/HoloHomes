#!/usr/bin/env python3
"""Independent oracle for the `stay_quotes` section of pricing-scenarios.json (hh-pricing-v2).

Written separately from the Rust (`pricing.rs`) and TypeScript (`unyt/lib/pricing.ts`)
implementations, with Python's Decimal and datetime, so the fixture's expected values do not come
from the code they test. Rules: docs/PRICING.md.

    python3 unyt/test/fixtures/stay_quotes_oracle.py          # rewrite stay_quotes in place
    python3 unyt/test/fixtures/stay_quotes_oracle.py --check  # fail if the fixture is stale
"""
import datetime as dt
import json
import pathlib
import sys
from decimal import ROUND_HALF_UP, Decimal

FIXTURE = pathlib.Path(__file__).with_name("pricing-scenarios.json")
CENT = Decimal("0.01")
UTC = dt.timezone.utc
POLICY_SHARE = {"flexible_v1": Decimal("0.5"), "moderate_v1": Decimal("0.5"), "strict_v1": Decimal("1")}
MAX_NIGHTS = 3660
MAX_PRICE = Decimal(1_000_000_000)


def us(date: str) -> int:
    d = dt.datetime.fromisoformat(date).replace(tzinfo=UTC)
    return int(d.timestamp()) * 1_000_000


def fmt(x: Decimal) -> str:
    """Shortest exact decimal string, at most 6 places."""
    q = x.quantize(Decimal("0.000001"))
    assert q == x, f"{x} has more than 6 decimals"
    s = format(q, "f")
    return s.rstrip("0").rstrip(".") if "." in s else s


def listed(price) -> Decimal | None:
    if price is None or price <= 0:
        return None
    p = Decimal(str(price))
    if p > MAX_PRICE:
        raise ValueError("larger than the supported maximum")
    return p.quantize(Decimal("0.000001"), ROUND_HALF_UP)


def pct(amount: Decimal, percent: int) -> Decimal:
    return (amount * percent / 100).quantize(CENT, ROUND_HALF_UP)


def price(case: dict) -> dict:
    lst = case["listing"]
    check_in = dt.datetime.fromtimestamp(case["check_in_us"] / 1e6, UTC)
    stay_us = case["check_out_us"] - case["check_in_us"]
    if stay_us < 86_400_000_000:
        raise ValueError("A stay must be at least one night")
    nights = stay_us // 86_400_000_000
    if nights > MAX_NIGHTS:
        raise ValueError(f"A stay can be at most {MAX_NIGHTS} nights")
    base = listed(lst["nightly_price"])
    if base is None:
        raise ValueError("This listing has no nightly price")
    mult = lst.get("weekend_multiplier")
    weekend = base if mult is None else (base * Decimal(str(mult))).quantize(CENT, ROUND_HALF_UP)
    cleaning = listed(lst.get("cleaning_fee", 0)) or Decimal(0)
    fee = Decimal(case["service_fee"])
    disc = lst.get("discounts") or {}
    offer = disc.get("special_offer")
    if offer and offer["percent"] <= 0:
        offer = None

    counts = {"standard": 0, "weekend": 0, "custom": 0}
    sums = {"standard": Decimal(0), "weekend": Decimal(0), "custom": Decimal(0)}
    promo, promo_nights = Decimal(0), 0
    first = check_in.date()
    for i in range(nights):
        day = first + dt.timedelta(days=i)
        iso = day.isoformat()
        custom = listed(lst.get("custom_day_prices", {}).get(iso))
        if custom is not None:
            kind, rate = "custom", custom
        elif day.weekday() in (4, 5) and weekend != base:  # Friday, Saturday nights
            kind, rate = "weekend", weekend
        else:
            kind, rate = "standard", base
        counts[kind] += 1
        sums[kind] += rate
        if offer and (offer.get("valid_from") or iso) <= iso <= (offer.get("valid_to") or iso):
            promo_nights += 1
            promo += min(pct(rate, offer["percent"]), rate)
    subtotal = sum(sums.values())

    candidates = []  # in tie-break order: monthly, weekly, promotion
    if disc.get("monthly_percent") and nights >= 28:
        candidates.append(("Monthly", disc["monthly_percent"], nights, pct(subtotal, disc["monthly_percent"])))
    if disc.get("weekly_percent") and nights >= 7:
        candidates.append(("Weekly", disc["weekly_percent"], nights, pct(subtotal, disc["weekly_percent"])))
    if offer and promo > 0:
        candidates.append(("Promotion", offer["percent"], promo_nights, promo))
    best = None
    for c in candidates:
        if c[3] > 0 and (best is None or c[3] > best[3]):
            best = c
    discount_amount = min(best[3], subtotal) if best else Decimal(0)
    discounted = subtotal - discount_amount
    host_accommodation = discounted + cleaning
    deposit = base * case["deposit_nights"]
    total = host_accommodation + deposit + fee
    share = POLICY_SHARE[case["policy"]]
    # Both amounts are integer floors of micro-units, as the contract defines them.
    floor_micros = lambda x: Decimal(int(x * 1_000_000)) / 1_000_000
    return {
        "pricing_version": "hh-pricing-v2",
        "nights": nights,
        "standard_nights": counts["standard"],
        "weekend_nights": counts["weekend"],
        "custom_nights": counts["custom"],
        "base_rate": fmt(base),
        "weekend_rate": fmt(weekend),
        "standard_amount": fmt(sums["standard"]),
        "weekend_amount": fmt(sums["weekend"]),
        "custom_amount": fmt(sums["custom"]),
        "accommodation_subtotal": fmt(subtotal),
        "discount": None
        if best is None
        else {"kind": best[0], "percent": best[1], "eligible_nights": best[2], "amount": fmt(best[3])},
        "discounted_accommodation": fmt(discounted),
        "cleaning_fee": fmt(cleaning),
        "host_accommodation": fmt(host_accommodation),
        "deposit": fmt(deposit),
        "service_fee": fmt(fee),
        "total": fmt(total),
        "fee_receiver_payout": fmt(fee),
        "late_cancel_host_payout": fmt(floor_micros(discounted * share)),
        "signed_late_cancel_host_amount": fmt(floor_micros(host_accommodation * share)),
    }


def L(nightly, **kw):
    return {
        "nightly_price": nightly,
        "weekend_multiplier": kw.get("weekend"),
        "custom_day_prices": kw.get("custom", {}),
        "cleaning_fee": kw.get("cleaning", 0),
        "discounts": kw.get("discounts"),
    }


def D(weekly=None, monthly=None, offer=None):
    return {"weekly_percent": weekly, "monthly_percent": monthly, "special_offer": offer}


def O(percent, frm=None, to=None, label="Promotion"):
    return {"label": label, "percent": percent, "valid_from": frm, "valid_to": to}


# name, currency, listing, check-in, check-out, deposit nights, service fee, policy
CASES = [
    ("weekday-only stay (Mon-Thu) at the base rate", "GBP", L(100, weekend=1.2, cleaning=40), "2027-01-04", "2027-01-07", 1, "5", "flexible_v1"),
    ("weekend-only stay (Fri and Sat nights) at the weekend rate", "GBP", L(100, weekend=1.2, cleaning=40), "2027-01-08", "2027-01-10", 1, "5", "flexible_v1"),
    ("the brief's example: 3 standard + 2 weekend nights, 10% promotion, cleaning, deposit, fee", "GBP", L(100, weekend=1.2, cleaning=40, discounts=D(offer=O(10, label="Winter offer"))), "2027-01-06", "2027-01-11", 1, "15", "flexible_v1"),
    ("one cleaning fee across ten nights", "EUR", L(80, weekend=1.25, cleaning=55), "2027-02-01", "2027-02-11", 1, "5", "moderate_v1"),
    ("six nights: below the weekly discount", "GBP", L(100, discounts=D(weekly=10, monthly=20)), "2027-01-04", "2027-01-10", 1, "5", "flexible_v1"),
    ("seven nights: the weekly discount applies", "GBP", L(100, discounts=D(weekly=10, monthly=20)), "2027-01-04", "2027-01-11", 1, "5", "flexible_v1"),
    ("twenty-seven nights: weekly, not monthly", "USD", L(100, discounts=D(weekly=10, monthly=20)), "2027-03-01", "2027-03-28", 1, "5", "strict_v1"),
    ("twenty-eight nights: the monthly discount applies", "USD", L(100, discounts=D(weekly=10, monthly=20)), "2027-03-01", "2027-03-29", 1, "5", "strict_v1"),
    ("weekly and monthly equal at 28 nights: monthly wins the tie", "GBP", L(50, discounts=D(weekly=15, monthly=15)), "2027-01-04", "2027-02-01", 1, "5", "flexible_v1"),
    ("short promotion loses to the weekly discount", "GBP", L(100, cleaning=30, discounts=D(weekly=10, offer=O(15, "2027-01-05", "2027-01-06"))), "2027-01-04", "2027-01-11", 1, "5", "flexible_v1"),
    ("large promotion beats the weekly discount (no stacking)", "GBP", L(100, cleaning=30, discounts=D(weekly=10, offer=O(50))), "2027-01-04", "2027-01-11", 1, "5", "flexible_v1"),
    ("promotion outside the stay's dates is not eligible", "GBP", L(100, discounts=D(offer=O(25, "2027-06-01", "2027-06-30"))), "2027-01-04", "2027-01-07", 1, "5", "flexible_v1"),
    ("promotion covering part of the stay discounts only its nights", "EUR", L(90, weekend=1.1, discounts=D(offer=O(20, "2027-01-08", "2027-01-09"))), "2027-01-06", "2027-01-11", 1, "5", "flexible_v1"),
    ("zero-percent promotion is ignored", "GBP", L(100, discounts=D(offer=O(0))), "2027-01-04", "2027-01-06", 1, "5", "flexible_v1"),
    ("fractional rates and percentages round half-up to the cent once", "GBP", L(33.33, weekend=1.15, cleaning=12.345, discounts=D(weekly=7)), "2027-01-04", "2027-01-13", 1, "2.5", "moderate_v1"),
    ("half-cent promotion per night rounds up", "USD", L(10.05, discounts=D(offer=O(10))), "2027-01-04", "2027-01-07", 1, "1", "flexible_v1"),
    ("custom day prices override the weekend rate", "GBP", L(100, weekend=1.5, custom={"2027-01-08": 175, "2027-01-11": 60.5}), "2027-01-07", "2027-01-12", 1, "5", "flexible_v1"),
    ("weekend multiplier below one makes weekends cheaper", "EUR", L(100, weekend=0.8), "2027-01-07", "2027-01-11", 1, "5", "flexible_v1"),
    ("leap day custom price", "GBP", L(70, custom={"2028-02-29": 99.99}), "2028-02-28", "2028-03-02", 1, "5", "flexible_v1"),
    ("UK spring-forward weekend (BST starts 2027-03-28)", "GBP", L(100, weekend=1.2, cleaning=25), "2027-03-26", "2027-03-30", 1, "5", "flexible_v1"),
    ("UK autumn-back weekend (BST ends 2027-10-31)", "GBP", L(100, weekend=1.2, cleaning=25), "2027-10-29", "2027-11-02", 1, "5", "flexible_v1"),
    ("US spring-forward weekend (DST starts 2027-03-14)", "USD", L(120, weekend=1.25, cleaning=35), "2027-03-12", "2027-03-15", 1, "5", "strict_v1"),
    ("strict policy: the host keeps all nights, never the cleaning fee", "GBP", L(100, weekend=1.2, cleaning=40), "2027-01-06", "2027-01-11", 1, "5", "strict_v1"),
    ("large valid amounts: 30 nights at 999,999,999.99 with cleaning and a weekly discount", "USD", L(999999999.99, weekend=1.01, cleaning=999999999.99, discounts=D(weekly=5)), "2027-01-04", "2027-02-03", 30, "999999.99", "flexible_v1"),
    ("plain listing prices exactly as the original nightly-only quote", "GBP", L(50), "2027-01-11", "2027-01-14", 1, "5", "flexible_v1"),
    ("live suite stay: weekend, cleaning and weekly discount, small enough for the devnet credit limit", "GBP", L(20, weekend=1.5, cleaning=15, discounts=D(weekly=10)), "2027-01-06", "2027-01-13", 1, "5", "flexible_v1"),
]

ERROR_CASES = [
    ("same-day stay is refused", "GBP", L(100), "2027-01-04", "2027-01-04", "at least one night"),
    ("no nightly price is refused", "GBP", L(0), "2027-01-04", "2027-01-06", "no nightly price"),
    ("longer than ten years is refused", "GBP", L(100), "2027-01-01", "2037-01-09", "at most 3660 nights"),
    ("a listed price above the maximum is refused", "GBP", L(1_000_000_001), "2027-01-04", "2027-01-05", "supported maximum"),
]


def build() -> list:
    out = []
    for name, cur, listing, a, b, dep, fee, policy in CASES:
        case = {
            "name": name,
            "listing_currency": cur,
            "currency": f"HHT-{cur}",
            "listing": listing,
            "check_in": a,
            "check_out": b,
            "check_in_us": us(a),
            "check_out_us": us(b),
            "deposit_nights": dep,
            "service_fee": fee,
            "policy": policy,
        }
        case["expect"] = price(case)
        out.append(case)
    for name, cur, listing, a, b, err in ERROR_CASES:
        case = {
            "name": name,
            "listing_currency": cur,
            "currency": f"HHT-{cur}",
            "listing": listing,
            "check_in": a,
            "check_out": b,
            "check_in_us": us(a),
            "check_out_us": us(b),
            "deposit_nights": 1,
            "service_fee": "5",
            "policy": "flexible_v1",
            "error": err,
        }
        try:
            price(case)
        except ValueError as e:
            assert err in str(e), (name, e)
        else:
            raise AssertionError(f"{name}: expected an error")
        out.append(case)
    return out


if __name__ == "__main__":
    fixture = json.loads(FIXTURE.read_text())
    quotes = build()
    if "--check" in sys.argv:
        if fixture.get("stay_quotes") != quotes:
            sys.exit("stay_quotes is stale: run stay_quotes_oracle.py")
        print(f"stay_quotes: {len(quotes)} cases up to date")
    else:
        fixture["stay_quotes"] = quotes
        FIXTURE.write_text(json.dumps(fixture, indent=1, ensure_ascii=False) + "\n")
        print(f"wrote {len(quotes)} stay_quotes")
