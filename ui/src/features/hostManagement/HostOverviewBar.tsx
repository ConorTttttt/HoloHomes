import {
  Building2,
  CalendarCheck2,
  Eye,
  EyeOff,
  Home,
  Inbox,
} from 'lucide-react';
import type {
  HostBookingFilter,
  HostOverviewMetrics,
  HostPropertyFilter,
} from './hostMetrics';

export type OverviewDestination =
  | { tab: 'listings'; propertyFilter: HostPropertyFilter }
  | { tab: 'requests'; bookingFilter: HostBookingFilter };

type HostOverviewBarProps = {
  metrics: HostOverviewMetrics;
  activeTab: 'listings' | 'requests' | 'calendar';
  propertyFilter: HostPropertyFilter;
  bookingFilter: HostBookingFilter;
  onNavigate: (dest: OverviewDestination) => void;
};

/**
 * Compact overview strip giving hosts immediate visibility into property status
 * and canonical booking counts, with direct click-through navigation to filtered views.
 */
export function HostOverviewBar({
  metrics,
  activeTab,
  propertyFilter,
  bookingFilter,
  onNavigate,
}: HostOverviewBarProps) {
  const cards: Array<{
    id: string;
    testId: string;
    label: string;
    value: number;
    icon: typeof Home;
    active: boolean;
    toneClass: string;
    dest: OverviewDestination;
  }> = [
    {
      id: 'total-properties',
      testId: 'overview-total-properties',
      label: 'Total properties',
      value: metrics.totalProperties,
      icon: Building2,
      active: activeTab === 'listings' && propertyFilter === 'all',
      toneClass: 'text-[#231D1A]',
      dest: { tab: 'listings', propertyFilter: 'all' },
    },
    {
      id: 'live-properties',
      testId: 'overview-live-properties',
      label: 'Live properties',
      value: metrics.liveProperties,
      icon: Eye,
      active: activeTab === 'listings' && propertyFilter === 'live',
      toneClass: 'text-[#1F6E4A]',
      dest: { tab: 'listings', propertyFilter: 'live' },
    },
    {
      id: 'hidden-properties',
      testId: 'overview-hidden-properties',
      label: 'Hidden properties',
      value: metrics.hiddenProperties,
      icon: EyeOff,
      active: activeTab === 'listings' && propertyFilter === 'hidden',
      toneClass: metrics.hiddenProperties > 0 ? 'text-[#B45309]' : 'text-[#6B625C]',
      dest: { tab: 'listings', propertyFilter: 'hidden' },
    },
    {
      id: 'pending-requests',
      testId: 'overview-pending-requests',
      label: 'Pending booking requests',
      value: metrics.pendingRequests,
      icon: Inbox,
      active: activeTab === 'requests' && bookingFilter === 'pending',
      toneClass: metrics.pendingRequests > 0 ? 'text-[#B86B21]' : 'text-[#231D1A]',
      dest: { tab: 'requests', bookingFilter: 'pending' },
    },
    {
      id: 'upcoming-reservations',
      testId: 'overview-upcoming-reservations',
      label: 'Upcoming reservations',
      value: metrics.upcomingReservations,
      icon: CalendarCheck2,
      active: activeTab === 'requests' && bookingFilter === 'upcoming',
      toneClass: 'text-[#231D1A]',
      dest: { tab: 'requests', bookingFilter: 'upcoming' },
    },
    {
      id: 'current-stays',
      testId: 'overview-current-stays',
      label: 'Current stays',
      value: metrics.currentStays,
      icon: Home,
      active: activeTab === 'requests' && bookingFilter === 'current',
      toneClass: metrics.currentStays > 0 ? 'text-[#1F6E4A]' : 'text-[#231D1A]',
      dest: { tab: 'requests', bookingFilter: 'current' },
    },
  ];

  return (
    <section
      aria-label="Host activity overview"
      data-testid="host-overview-bar"
      className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
    >
      {cards.map((card) => {
        const Icon = card.icon;
        const isHiddenCard = card.id === 'hidden-properties' && metrics.hiddenProperties > 0;
        return (
          <button
            key={card.id}
            type="button"
            data-testid={card.testId}
            aria-pressed={card.active}
            onClick={() => onNavigate(card.dest)}
            className={`flex flex-col justify-between rounded-xl border px-3.5 py-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2B2320] cursor-pointer motion-reduce:transition-none ${
              card.active
                ? 'border-[#2B2320] bg-[#FAF9F6] ring-1 ring-[#2B2320]'
                : isHiddenCard
                  ? 'border-[#F59E0B]/60 bg-[#FFFBEB] hover:border-[#D97706]'
                  : 'border-[#E8E2D9] bg-white hover:border-[#D4CBC0] hover:bg-[#FAF9F6]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium leading-tight text-[#6B625C]">
                {card.label}
              </span>
              <Icon className={`h-3.5 w-3.5 shrink-0 ${card.toneClass}`} aria-hidden="true" />
            </div>
            <span className={`mt-1.5 text-xl font-bold tabular-nums ${card.toneClass}`}>
              {card.value}
            </span>
          </button>
        );
      })}
    </section>
  );
}
