import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, Compass, Heart, Home, Luggage, MessageSquare, ShieldCheck, User, Wallet } from 'lucide-react';
import { CURRENCY_OPTIONS, getCurrencyOption, type CurrencyCode } from '../lib/currency';
import type { IdentityLink } from '../adapters/HoloHomesAdapter';

export type AppView = 'explore' | 'saved' | 'trips' | 'host' | 'messages' | 'wallet' | 'account';

const MOBILE_TITLES: Record<Exclude<AppView, 'explore'>, string> = {
  saved: 'Saved',
  trips: 'Trips',
  host: 'Hosting',
  messages: 'Messages',
  wallet: 'Wallet',
  account: 'Account',
};

type HeaderProps = {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  identityLinks: IdentityLink[];
  currency: CurrencyCode;
  onChangeCurrency: (currency: CurrencyCode) => void;
  savedCount: number;
  upcomingTripsCount: number;
  tripsUnreadCount?: number;
  hostUnreadCount?: number;
  /** Unread private messages across all conversations. */
  messagesUnreadCount?: number;
  /** A listing or the phone map fills the screen: the phone's bars step aside. */
  immersive?: 'none' | 'map' | 'listing';
  /** Leaves a page that has no tab of its own (Saved, Wallet). */
  onBack?: () => void;
};

export function shortKey(key: string): string {
  if (key.length <= 14) return key;
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}

export function Header({
  activeView,
  onSelectView,
  identityLinks,
  currency,
  onChangeCurrency,
  savedCount,
  upcomingTripsCount,
  tripsUnreadCount = 0,
  hostUnreadCount = 0,
  messagesUnreadCount = 0,
  immersive = 'none',
  onBack,
}: HeaderProps) {
  const isVerified = identityLinks.length > 0;
  const [currencyMenuOpen, setCurrencyMenuOpen] = useState(false);
  const currencyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!currencyMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (currencyRef.current && !currencyRef.current.contains(e.target as Node)) {
        setCurrencyMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCurrencyMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [currencyMenuOpen]);

  const activeCurrencyOpt = getCurrencyOption(currency);
  const hasNoTab = activeView === 'saved' || activeView === 'wallet';
  const tabs = [
    { view: 'explore', label: 'Explore', Icon: Compass, badge: 0, badgeLabel: '' },
    { view: 'trips', label: 'Trips', Icon: Luggage, badge: tripsUnreadCount, badgeLabel: 'updates' },
    { view: 'host', label: 'Host', Icon: Home, badge: hostUnreadCount, badgeLabel: 'need attention' },
    { view: 'messages', label: 'Messages', Icon: MessageSquare, badge: messagesUnreadCount, badgeLabel: 'unread' },
    { view: 'account', label: 'Account', Icon: User, badge: 0, badgeLabel: '' },
  ] as const;

  return (
    <>
      <header
        className={`z-40 bg-[#FAF9F6] pt-[var(--safe-top)] md:sticky md:top-0 md:block md:border-b md:border-[#E8E2D9] md:bg-white/95 md:pt-0 md:backdrop-blur-sm ${
          immersive !== 'none' ? 'hidden' : activeView === 'explore' ? '' : 'sticky top-0'
        }`}
      >
        {/* Phone app bar */}
        <div className="flex h-14 items-center justify-between gap-2 px-4 md:hidden">
          <div className="flex min-w-0 items-center gap-1">
            {hasNoTab && (
              <button
                type="button"
                onClick={onBack}
                aria-label="Back"
                className="-ml-2.5 flex h-11 w-11 items-center justify-center rounded-full text-[#231D1A] active:bg-[#F4EDE4] cursor-pointer"
              >
                <ChevronLeft className="h-6 w-6" aria-hidden="true" />
              </button>
            )}
            {activeView === 'explore' ? (
              <span className="font-editorial text-[1.45rem] font-semibold tracking-tight">
                <span className="text-[#2B2320]">Holo</span>
                <span className="text-[#B86B21]">Homes</span>
              </span>
            ) : (
              <span aria-hidden="true" className="font-editorial truncate text-[1.5rem] font-semibold tracking-tight">
                {MOBILE_TITLES[activeView]}
              </span>
            )}
          </div>
          <div className="-mr-2 flex items-center">
            <button
              type="button"
              onClick={() => onSelectView('saved')}
              aria-label={`Saved stays (${savedCount})`}
              aria-current={activeView === 'saved' ? 'page' : undefined}
              className="flex h-11 w-11 items-center justify-center rounded-full text-[#231D1A] active:bg-[#F4EDE4] cursor-pointer"
            >
              <Heart
                className={`h-[22px] w-[22px] ${activeView === 'saved' ? 'fill-[#B86B21] text-[#B86B21]' : ''}`}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={() => onSelectView('wallet')}
              aria-label="Open Wallet"
              aria-current={activeView === 'wallet' ? 'page' : undefined}
              className="flex h-11 w-11 items-center justify-center rounded-full text-[#231D1A] active:bg-[#F4EDE4] cursor-pointer"
            >
              <Wallet
                className={`h-[22px] w-[22px] ${activeView === 'wallet' ? 'text-[#B86B21]' : ''}`}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="mx-auto hidden h-16 max-w-[1600px] items-center justify-between gap-2 px-3 md:flex md:px-4 lg:gap-8 lg:px-8">
          {/* Zone 1: Brand wordmark */}
          <button
            type="button"
            onClick={() => onSelectView('explore')}
            className="font-editorial text-[1.3rem] sm:text-[1.45rem] font-semibold tracking-tight whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#B86B21]"
          >
            <span className="text-[#2B2320]">Holo</span>
            <span className="text-[#B86B21]">Homes</span>
          </button>

          {/* Zone 2: Clean single-line navigation links */}
          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-3 lg:gap-6 xl:gap-7 max-lg:[&>button]:text-[13px]">
            <button
              type="button"
              onClick={() => onSelectView('explore')}
              className={`relative py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'explore'
                  ? 'text-[#2B2320] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#B86B21]'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              Explore
            </button>

            <button
              type="button"
              onClick={() => onSelectView('saved')}
              className={`relative py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'saved'
                  ? 'text-[#2B2320] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#B86B21]'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              Saved{savedCount > 0 ? ` (${savedCount})` : ''}
            </button>

            <button
              type="button"
              onClick={() => onSelectView('trips')}
              className={`relative inline-flex items-center gap-1.5 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'trips'
                  ? 'text-[#2B2320] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#B86B21]'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              <span>Trips{upcomingTripsCount > 0 ? ` (${upcomingTripsCount})` : ''}</span>
              {tripsUnreadCount > 0 && (
                <span
                  aria-label={`${tripsUnreadCount} unread trip notifications`}
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#C83E37] px-1 text-[10px] font-bold text-white tabular-nums"
                >
                  {tripsUnreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => onSelectView('host')}
              className={`relative inline-flex items-center gap-1.5 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'host'
                  ? 'text-[#2B2320] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#B86B21]'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              <span>
                Hosting
              </span>
              {hostUnreadCount > 0 && (
                <span
                  aria-label={`${hostUnreadCount} reservations need attention`}
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#C83E37] px-1 text-[10px] font-bold text-white tabular-nums"
                >
                  {hostUnreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => onSelectView('messages')}
              className={`relative inline-flex items-center gap-1.5 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'messages'
                  ? 'text-[#2B2320] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#B86B21]'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              <span>Messages</span>
              {messagesUnreadCount > 0 && (
                <span
                  aria-label={`${messagesUnreadCount} unread messages`}
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#C83E37] px-1 text-[10px] font-bold text-white tabular-nums"
                >
                  {messagesUnreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => onSelectView('wallet')}
              className={`relative inline-flex items-center gap-1.5 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'wallet'
                  ? 'text-[#2B2320] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#B86B21]'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              <Wallet className="hidden h-3.5 w-3.5 lg:block" aria-hidden="true" />
              <span>Wallet</span>
            </button>
          </nav>

          {/* Zone 3: Styled Currency Switcher Popover + Account / Verified chip */}
          <div className="flex items-center gap-2 shrink-0">
            <div ref={currencyRef} className="relative">
              <button
                type="button"
                aria-label="Display currency"
                aria-haspopup="listbox"
                aria-expanded={currencyMenuOpen}
                onClick={() => setCurrencyMenuOpen((o) => !o)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  currency === 'HF'
                    ? 'border-[#C7D2FE] bg-[#EEF2FF] text-[#4338CA] hover:bg-[#E0E7FF]'
                    : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                }`}
              >
                <span>{activeCurrencyOpt.shortLabel}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${currencyMenuOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {currencyMenuOpen && (
                <div
                  role="listbox"
                  aria-label="Select display currency"
                  className="absolute right-0 top-full z-50 mt-2 w-56 overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white p-1.5 shadow-[0_14px_34px_rgba(35,29,26,0.14)]"
                >
                  {CURRENCY_OPTIONS.map((opt) => {
                    const active = opt.code === currency;
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => {
                          onChangeCurrency(opt.code);
                          setCurrencyMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#F4EDE4] font-semibold text-[#231D1A]'
                            : 'text-[#6B625C] hover:bg-[#FAF9F6] hover:text-[#231D1A]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#231D1A]">{opt.shortLabel}</span>
                            {opt.code === 'HF' && (
                              <span className="rounded-md border border-[#C7D2FE] bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#4338CA]">
                                P2P
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[11px] font-normal text-[#6B625C]">
                            {opt.code === 'HF' ? 'HoloFuel · demo estimate' : opt.label.split(' (')[0]}
                          </div>
                        </div>
                        {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onSelectView('account')}
              aria-label="Open Account dashboard"
              className={`inline-flex items-center gap-2 rounded-full border py-1 pl-1.5 pr-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'account'
                  ? 'border-[#B86B21] bg-[#FFF8EF] text-[#231D1A]'
                  : isVerified
                    ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A] hover:bg-[#DCF0E5]'
                    : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
              }`}
            >
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full ${
                  isVerified
                    ? 'bg-[#1F6E4A] text-white'
                    : 'bg-[#EDE7DE] text-[#231D1A]'
                }`}
              >
                {isVerified ? (
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <User className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </span>
              <span>{isVerified ? 'Verified' : 'Account'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Phone tab bar. A listing hides it: its own booking bar takes that place. */}
      <nav
        aria-label="Mobile navigation"
        className={`fixed inset-x-0 bottom-0 z-40 h-[var(--tabbar)] grid-cols-5 border-t border-[#E8E2D9] bg-white pb-[var(--safe-bottom)] md:hidden ${
          immersive === 'listing' ? 'hidden' : 'grid'
        }`}
      >
        {tabs.map(({ view, label, Icon, badge, badgeLabel }) => {
          const active = activeView === view;
          return (
            <button
              key={view}
              type="button"
              onClick={() => onSelectView(view)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-1 text-[11px] font-semibold cursor-pointer ${
                active ? 'text-[#B86B21]' : 'text-[#6B625C]'
              }`}
            >
              <span className="relative">
                <Icon className="h-6 w-6" strokeWidth={active ? 2.2 : 1.7} aria-hidden="true" />
                {badge > 0 && (
                  <span className="absolute -right-2.5 -top-1 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border-2 border-white bg-[#C83E37] px-1 text-[10px] leading-none font-bold text-white tabular-nums">
                    <span aria-hidden="true">{badge > 99 ? '99+' : badge}</span>
                  </span>
                )}
              </span>
              <span>{label}</span>
              {badge > 0 && <span className="sr-only">{`, ${badge} ${badgeLabel}`}</span>}
            </button>
          );
        })}
      </nav>
    </>
  );
}
