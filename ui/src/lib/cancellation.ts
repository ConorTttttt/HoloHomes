import type { CancellationPolicy } from '../adapters/HoloHomesAdapter';
import { addDaysIso, formatShortDate, todayIsoDate, unixUsToIsoDate, US_PER_DAY } from './dates';

export type CancellationTierInfo = {
  tier: CancellationPolicy;
  tagline: string;
  summary: string;
  details: string[];
};

export const CANCELLATION_POLICY_TIERS: Record<CancellationPolicy, CancellationTierInfo> = {
  Flexible: {
    tier: 'Flexible',
    tagline: 'Full refund up to 24 hours before check-in',
    summary:
      'Full refund up to 24 hours before check-in; 50% refund on remaining nights after that.',
    details: [
      'Cancel up to 24 hours before check-in for a full refund, including the cleaning fee and the escrow fee.',
      'Cancel within 24 hours of check-in and receive a 50% refund on remaining nights after the first night.',
    ],
  },
  Moderate: {
    tier: 'Moderate',
    tagline: 'Full refund up to 5 days before check-in',
    summary:
      'Full refund up to 5 days before check-in (plus a 48-hour grace period after booking if check-in is 14+ days away). Between 5 days and check-in, 50% refund on nightly rate; cleaning fee refunded if cancelled before check-in.',
    details: [
      'Cancel at least 5 days before check-in for a full refund.',
      'Includes a 48-hour grace period after booking for a full refund when check-in is 14 or more days away.',
      'Cancel within 5 days of check-in for a 50% refund on the nightly rate; cleaning fee is refunded if cancelled before check-in.',
    ],
  },
  Strict: {
    tier: 'Strict',
    tagline: '50% refund up to 7 days before check-in',
    summary:
      'Full refund within 48 hours of booking (if check-in is 14+ days away); 50% refund up to 7 days before check-in; non-refundable within 7 days.',
    details: [
      'Full refund within 48 hours of booking if check-in is at least 14 days away.',
      '50% refund on the nightly rate if cancelled at least 7 days before check-in.',
      'Non-refundable for cancellations made within 7 days of check-in.',
    ],
  },
};

export type RefundStage = {
  label: string;
  dateLabel: string;
  refundLabel: string;
  tone: 'full' | 'partial' | 'none';
};

export type CancellationTimeline = {
  policy: CancellationPolicy;
  headline: string;
  subline: string;
  stages: RefundStage[];
  bullets: string[];
  hasExactDates: boolean;
};

/**
 * Computes exact guest-facing cancellation deadlines and a 3-stage refund bar
 * from the selected check-in timestamp (Unix microseconds) and policy tier.
 */
export function buildCancellationTimeline(
  policy: CancellationPolicy,
  checkInUs: number | null,
  nowUs: number = Date.now() * 1000,
): CancellationTimeline {
  const info = CANCELLATION_POLICY_TIERS[policy];

  if (!checkInUs) {
    if (policy === 'Flexible') {
      return {
        policy,
        headline: 'Free cancellation up to 24 hours before check-in',
        subline: '50% refund on remaining nights after that.',
        stages: [
          { label: 'Up to 24 hrs before', dateLabel: 'Before check-in', refundLabel: '100% refund', tone: 'full' },
          { label: 'Within 24 hrs', dateLabel: 'After deadline', refundLabel: '50% nights', tone: 'partial' },
          { label: 'Check-in', dateLabel: 'Arrival day', refundLabel: 'Stay begins', tone: 'none' },
        ],
        bullets: info.details,
        hasExactDates: false,
      };
    }
    if (policy === 'Moderate') {
      return {
        policy,
        headline: 'Free cancellation up to 5 days before check-in',
        subline: '50% nightly refund until check-in · Cleaning fee refunded before arrival.',
        stages: [
          { label: '5+ days before', dateLabel: 'Full refund', refundLabel: '100% refund', tone: 'full' },
          { label: 'Within 5 days', dateLabel: 'Before check-in', refundLabel: '50% + cleaning', tone: 'partial' },
          { label: 'Check-in', dateLabel: 'Arrival day', refundLabel: 'Non-refundable', tone: 'none' },
        ],
        bullets: info.details,
        hasExactDates: false,
      };
    }
    return {
      policy,
      headline: 'Full refund for 48 hours (14+ days out) · 50% refund up to 7 days before',
      subline: 'Non-refundable within 7 days of check-in.',
      stages: [
        { label: '48 hrs after booking', dateLabel: 'If 14+ days out', refundLabel: '100% refund', tone: 'full' },
        { label: '7+ days before', dateLabel: 'Partial refund', refundLabel: '50% refund', tone: 'partial' },
        { label: 'Within 7 days', dateLabel: 'Before check-in', refundLabel: 'No refund', tone: 'none' },
      ],
      bullets: info.details,
      hasExactDates: false,
    };
  }

  const checkInIso = unixUsToIsoDate(checkInUs);
  const checkInLabel = formatShortDate(checkInIso);
  const nowIso = todayIsoDate(new Date(Math.floor(nowUs / 1000)));
  const daysUntilCheckIn = Math.floor((checkInUs - nowUs) / US_PER_DAY);
  const graceEndIso = addDaysIso(nowIso, 2);
  const graceEndLabel = formatShortDate(graceEndIso);

  if (policy === 'Flexible') {
    const freeUntilIso = addDaysIso(checkInIso, -1);
    const freeUntilLabel = formatShortDate(freeUntilIso);
    const hasFreeWindow = daysUntilCheckIn >= 1;

    return {
      policy,
      headline: hasFreeWindow
        ? `Free cancellation before ${freeUntilLabel} · 50% refund after`
        : `50% refund on remaining nights after check-in (${checkInLabel})`,
      subline: hasFreeWindow
        ? `Cancel before ${freeUntilLabel} for a full refund; 50% refund on remaining nights after that.`
        : 'Within 24 hours of check-in: 50% refund applies to remaining nights.',
      stages: [
        {
          label: 'Full refund',
          dateLabel: `Before ${freeUntilLabel}`,
          refundLabel: '100%',
          tone: 'full',
        },
        {
          label: 'Partial refund',
          dateLabel: `${freeUntilLabel} – ${checkInLabel}`,
          refundLabel: '50% nights',
          tone: 'partial',
        },
        {
          label: 'Check-in',
          dateLabel: checkInLabel,
          refundLabel: 'Stay begins',
          tone: 'none',
        },
      ],
      bullets: [
        `Full refund if you cancel before ${freeUntilLabel} (24 hours before check-in on ${checkInLabel}).`,
        `After ${freeUntilLabel}, receive a 50% refund on remaining nights.`,
      ],
      hasExactDates: true,
    };
  }

  if (policy === 'Moderate') {
    const freeUntilIso = addDaysIso(checkInIso, -5);
    const freeUntilLabel = formatShortDate(freeUntilIso);
    const hasFreeWindow = daysUntilCheckIn >= 5;
    const hasGracePeriod = daysUntilCheckIn >= 14;

    return {
      policy,
      headline: hasFreeWindow
        ? `Free cancellation before ${freeUntilLabel} · 50% refund until check-in`
        : `50% nightly refund before ${checkInLabel} · Cleaning fee refunded`,
      subline: hasGracePeriod
        ? `Includes a 48-hour grace period until ${graceEndLabel}. Cleaning fee refunded if cancelled before ${checkInLabel}.`
        : `Between ${freeUntilLabel} and ${checkInLabel}, receive 50% back on the nightly rate plus full cleaning fee.`,
      stages: [
        {
          label: 'Full refund',
          dateLabel: `Before ${freeUntilLabel}`,
          refundLabel: '100%',
          tone: 'full',
        },
        {
          label: '50% + cleaning',
          dateLabel: `${freeUntilLabel} – ${checkInLabel}`,
          refundLabel: '50% rate',
          tone: 'partial',
        },
        {
          label: 'Check-in',
          dateLabel: checkInLabel,
          refundLabel: 'No refund',
          tone: 'none',
        },
      ],
      bullets: [
        `Full refund if you cancel before ${freeUntilLabel} (5 days before check-in on ${checkInLabel}).`,
        hasGracePeriod
          ? `48-hour grace period: full refund if cancelled by ${graceEndLabel} (check-in is 14+ days away).`
          : '48-hour grace period applies when booking 14 or more days before check-in.',
        `Between ${freeUntilLabel} and ${checkInLabel}, receive a 50% refund on the nightly rate; cleaning fee is refunded if cancelled before check-in.`,
      ],
      hasExactDates: true,
    };
  }

  // Strict policy
  const halfUntilIso = addDaysIso(checkInIso, -7);
  const halfUntilLabel = formatShortDate(halfUntilIso);
  const hasGracePeriod = daysUntilCheckIn >= 14;
  const hasHalfWindow = daysUntilCheckIn >= 7;

  return {
    policy,
    headline: hasGracePeriod
      ? `Free cancellation until ${graceEndLabel} · 50% refund before ${halfUntilLabel}`
      : hasHalfWindow
        ? `50% refund before ${halfUntilLabel} · Non-refundable after`
        : `Non-refundable (check-in ${checkInLabel} is within 7 days)`,
    subline: hasGracePeriod
      ? `Full refund within 48 hours of booking; 50% refund up to ${halfUntilLabel}; non-refundable within 7 days of ${checkInLabel}.`
      : `50% refund up to 7 days before check-in (${halfUntilLabel}); non-refundable after that.`,
    stages: [
      {
        label: hasGracePeriod ? '48-hr grace' : 'Grace window',
        dateLabel: hasGracePeriod ? `Until ${graceEndLabel}` : 'Needs 14+ days',
        refundLabel: hasGracePeriod ? '100%' : 'Expired',
        tone: hasGracePeriod ? 'full' : 'none',
      },
      {
        label: '50% refund',
        dateLabel: `Before ${halfUntilLabel}`,
        refundLabel: '50%',
        tone: hasHalfWindow ? 'partial' : 'none',
      },
      {
        label: 'Non-refundable',
        dateLabel: `After ${halfUntilLabel}`,
        refundLabel: '0%',
        tone: 'none',
      },
    ],
    bullets: [
      hasGracePeriod
        ? `Full refund within 48 hours of booking (by ${graceEndLabel}) since check-in is 14+ days away.`
        : '48-hour full-refund grace period only applies when check-in is 14 or more days away.',
      `50% refund if cancelled before ${halfUntilLabel} (7 days before check-in on ${checkInLabel}).`,
      `Non-refundable if cancelled on or after ${halfUntilLabel}.`,
    ],
    hasExactDates: true,
  };
}
