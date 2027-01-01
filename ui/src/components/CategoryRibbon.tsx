import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Building2,
  Check,
  ChevronDown,
  Compass,
  Laptop,
  Leaf,
  List,
  Map as MapIcon,
  SlidersHorizontal,
  Sparkles,
  Trees,
  Users,
  Waves,
} from 'lucide-react';
import type { ListingCategory } from '../adapters/HomesDemoAdapter';
import { SORT_OPTIONS, type SortOption } from '../lib/pricing';

const CATEGORIES: { key: 'All' | ListingCategory; label: string; Icon: typeof Compass }[] = [
  { key: 'All', label: 'All stays', Icon: Compass },
  { key: 'City Loft', label: 'City Loft', Icon: Building2 },
  { key: 'Coastal', label: 'Coastal', Icon: Waves },
  { key: 'Countryside', label: 'Countryside', Icon: Trees },
  { key: 'Remote Work', label: 'Remote Work', Icon: Laptop },
  { key: 'Eco-Stay', label: 'Eco-Stay', Icon: Leaf },
  { key: 'Family', label: 'Family', Icon: Users },
  { key: 'Unique', label: 'Unique', Icon: Sparkles },
];

type CategoryRibbonProps = {
  selectedCategory: 'All' | ListingCategory;
  onSelectCategory: (cat: 'All' | ListingCategory) => void;
  activeFilterCount: number;
  onOpenFilters: () => void;
  viewMode: 'split' | 'list';
  onChangeViewMode: (mode: 'split' | 'list') => void;
  resultCount: number;
  sortBy: SortOption;
  onChangeSort: (sort: SortOption) => void;
};

export function CategoryRibbon({
  selectedCategory,
  onSelectCategory,
  activeFilterCount,
  onOpenFilters,
  viewMode,
  onChangeViewMode,
  resultCount,
  sortBy,
  onChangeSort,
}: CategoryRibbonProps) {
  const [sortOpen, setSortOpen] = useState(false);
  const sortRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sortOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (sortRef.current && !sortRef.current.contains(e.target as Node)) {
        setSortOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSortOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [sortOpen]);

  const activeSortLabel = SORT_OPTIONS.find((s) => s.value === sortBy)?.label ?? 'Recommended';

  return (
    <div className="md:border-b md:border-[#E8E2D9] md:bg-[#FAF9F6]">
      <div className="mx-auto flex max-w-[1600px] flex-col gap-2 px-4 pt-1 sm:px-6 md:flex-row md:items-center md:justify-between md:gap-3 md:py-2.5 lg:px-8">
        {/* Full-width scrollable category ribbon on mobile; flex-1 on desktop */}
        <div
          role="tablist"
          aria-label="Property categories"
          className="no-scrollbar -mx-4 flex items-stretch gap-6 overflow-x-auto px-4 md:mx-0 md:w-auto md:flex-1 md:items-center md:gap-5 md:px-0 md:py-0.5"
        >
          {CATEGORIES.map(({ key, label, Icon }) => {
            const active = selectedCategory === key;
            return (
              <button
                key={key}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => onSelectCategory(key)}
                className={`relative flex shrink-0 flex-col items-center gap-1 pb-2 pt-1.5 text-[11px] font-medium md:flex-row md:gap-1.5 md:py-2 md:text-xs whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'text-[#2B2320] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#B86B21]'
                    : 'text-[#6B625C] hover:text-[#231D1A]'
                }`}
              >
                <Icon className="h-5 w-5 md:h-3.5 md:w-3.5" strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Mobile Row 2 / Desktop Right Controls: Results count + Sort By popover + Filters + Desktop Map/List */}
        <div className="hidden shrink-0 items-center justify-between gap-2 md:flex md:w-auto md:justify-end md:pb-0">
          <span className="text-xs font-medium text-[#6B625C] tabular-nums hidden xl:inline">
            {resultCount} {resultCount === 1 ? 'stay' : 'stays'}
          </span>

          <div className="flex items-center gap-2">
            {/* Sort By Styled Popover */}
            <div ref={sortRef} className="relative">
              <button
                type="button"
                aria-label="Sort stays"
                aria-haspopup="listbox"
                aria-expanded={sortOpen}
                onClick={() => setSortOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] transition-colors hover:border-[#D4CBC0] whitespace-nowrap cursor-pointer"
              >
                <ArrowUpDown className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
                <span className="text-[#6B625C] font-medium">Sort:</span>
                <span className="max-w-[118px] truncate sm:max-w-none">{activeSortLabel}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-[#6B625C] transition-transform ${sortOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {sortOpen && (
                <div
                  role="listbox"
                  aria-label="Sort stays by"
                  className="absolute right-0 top-full z-40 mt-2 w-52 overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white p-1.5 shadow-[0_14px_34px_rgba(35,29,26,0.14)]"
                >
                  {SORT_OPTIONS.map((opt) => {
                    const active = opt.value === sortBy;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => {
                          onChangeSort(opt.value);
                          setSortOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#F4EDE4] font-semibold text-[#231D1A]'
                            : 'text-[#6B625C] hover:bg-[#FAF9F6] hover:text-[#231D1A]'
                        }`}
                      >
                        <span>{opt.label}</span>
                        {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onOpenFilters}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] transition-colors hover:border-[#D4CBC0] whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#B86B21] px-1 text-[10px] font-bold text-white tabular-nums">
                  {activeFilterCount}
                </span>
              )}
            </button>

            <div
              role="group"
              aria-label="View mode"
              className="hidden lg:inline-flex items-center rounded-xl border border-[#E8E2D9] bg-white p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'split'}
                title={viewMode === 'split' ? 'Hide map and expand list' : 'Show split map view'}
                onClick={() => onChangeViewMode(viewMode === 'split' ? 'list' : 'split')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'split'
                    ? 'bg-[#2B2320] text-white'
                    : 'text-[#6B625C] hover:text-[#231D1A]'
                }`}
              >
                <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Map</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                onClick={() => onChangeViewMode('list')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-[#2B2320] text-white'
                    : 'text-[#6B625C] hover:text-[#231D1A]'
                }`}
              >
                <List className="h-3.5 w-3.5" aria-hidden="true" />
                <span>List</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
