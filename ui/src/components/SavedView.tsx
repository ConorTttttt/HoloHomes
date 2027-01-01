import { PropertyNote } from './PropertyNote';
import { useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Compass,
  EyeOff,
  FolderHeart,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { ListingCard } from './ListingCard';
import { PhotoImg } from './PhotoImg';
import type { CurrencyCode } from '../lib/currency';
import type {
  ActionHash,
  ListingMatch,
  ListingPhoto,
  ListingReviews,
  SavedTripList,
} from '../adapters/HomesDemoAdapter';

type SavedViewProps = {
  agent: string;
  tripLists: SavedTripList[];
  allMatchesByHash: Record<ActionHash, ListingMatch>;
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  reviewsByHash: Record<ActionHash, ListingReviews>;
  hostVerifiedMap: Record<string, string | null>;
  nights: number;
  currency: CurrencyCode;
  compareHashes: ActionHash[];
  onOpenSaveModal: (hash: ActionHash) => void;
  onCreateTripList: (name: string, datesNote?: string) => Promise<void>;
  onRenameTripList: (listId: string, name: string, datesNote?: string) => Promise<void>;
  onDeleteTripList: (listId: string) => Promise<void>;
  onToggleCompare: (hash: ActionHash) => void;
  onOpenListing: (hash: ActionHash) => void;
  onExplore: () => void;
};

export function SavedView({
  agent,
  tripLists,
  allMatchesByHash,
  photosByHash,
  reviewsByHash,
  hostVerifiedMap,
  nights,
  currency,
  compareHashes,
  onOpenSaveModal,
  onCreateTripList,
  onRenameTripList,
  onDeleteTripList,
  onToggleCompare,
  onOpenListing,
  onExplore,
}: SavedViewProps) {
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDatesNote, setNewDatesNote] = useState('');

  const [editingListId, setEditingListId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDatesNote, setEditDatesNote] = useState('');

  const activeList = tripLists.find((l) => l.id === selectedListId) ?? null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    await onCreateTripList(newName.trim(), newDatesNote.trim() || undefined);
    setNewName('');
    setNewDatesNote('');
    setCreateOpen(false);
  };

  const startRename = (list: SavedTripList) => {
    setEditingListId(list.id);
    setEditName(list.name);
    setEditDatesNote(list.datesNote ?? '');
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingListId || !editName.trim()) return;
    await onRenameTripList(editingListId, editName.trim(), editDatesNote.trim());
    setEditingListId(null);
  };

  const handleDelete = async (listId: string) => {
    await onDeleteTripList(listId);
    if (selectedListId === listId) setSelectedListId(null);
  };

  // Detail view inside a specific Trip List
  if (activeList) {
    const listMatches = activeList.listingHashes
      .map((h) => allMatchesByHash[h])
      .filter((m): m is ListingMatch => Boolean(m));

    return (
      <div className="mx-auto max-w-[1280px] px-4 pb-10 pt-3 sm:px-6 md:pb-28 md:pt-8 lg:px-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setSelectedListId(null)}
            className="inline-flex items-center gap-2 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>All trip lists</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => startRename(activeList)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Rename</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDelete(activeList.id)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#C83E37]/30 bg-[#FDF2F1] px-3 py-2 text-xs font-semibold text-[#C83E37] hover:bg-[#FCE4E2] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Delete list</span>
            </button>
          </div>
        </div>

        <div className="border-b border-[#E8E2D9] pb-5">
          {editingListId === activeList.id ? (
            <form onSubmit={handleRenameSubmit} className="flex flex-wrap items-end gap-3">
              <label className="text-xs font-semibold text-[#231D1A]">
                List name
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="mt-1 block rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                />
              </label>
              <label className="text-xs font-semibold text-[#231D1A]">
                Dates note
                <input
                  type="text"
                  value={editDatesNote}
                  onChange={(e) => setEditDatesNote(e.target.value)}
                  placeholder="Optional"
                  className="mt-1 block rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                />
              </label>
              <button
                type="submit"
                className="rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditingListId(null)}
                className="rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
              >
                Cancel
              </button>
            </form>
          ) : (
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="font-editorial text-2xl font-semibold text-[#231D1A] sm:text-3xl">
                  {activeList.name}
                </h1>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[#6B625C]">
                  {activeList.datesNote && (
                    <span className="inline-flex items-center gap-1 font-medium text-[#231D1A]">
                      <Calendar className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                      {activeList.datesNote}
                    </span>
                  )}
                  <span>
                    Select up to 3 stays to compare stay prices, ratings, and amenities side by side.
                  </span>
                </div>
              </div>
              <span className="text-xs font-medium text-[#6B625C] tabular-nums">
                {listMatches.length} {listMatches.length === 1 ? 'stay' : 'stays'}
              </span>
            </div>
          )}
        </div>

        {listMatches.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-[#E8E2D9] bg-white p-10 text-center">
            <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
              This trip list is empty
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-[#6B625C]">
              Tap the heart icon on any property in Explore to add homes to “{activeList.name}”.
            </p>
            <button
              type="button"
              onClick={onExplore}
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
            >
              <Compass className="h-4 w-4" aria-hidden="true" />
              <span>Explore Stays</span>
            </button>
          </div>
        ) : (
          <div
            data-testid="saved-grid"
            className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
          >
            {listMatches.map((match) => {
              const author = match.record.signed_action.hashed.content.author;
              const listingReviews = reviewsByHash[match.listing_hash];
              const isHidden = match.listing.status === 'Archived';
              return (
                <div key={match.listing_hash} className="flex flex-col gap-2">
                  {isHidden && (
                    <div
                      data-testid={`saved-unavailable-${match.listing_hash}`}
                      className="flex items-center gap-2 rounded-xl border border-[#F59E0B]/60 bg-[#FFFBEB] px-3 py-2 text-xs font-medium text-[#92400E]"
                    >
                      <EyeOff className="h-3.5 w-3.5 shrink-0 text-[#B45309]" aria-hidden="true" />
                      <span>Hidden by host · Currently unavailable for new bookings</span>
                    </div>
                  )}
                  <ListingCard
                    match={match}
                    photos={photosByHash[match.listing_hash] ?? []}
                    nights={nights}
                    currency={currency}
                    hostVerified={Boolean(hostVerifiedMap[author])}
                    verifiedReviewCount={listingReviews?.summary.verified_review_count ?? 0}
                    isHovered={false}
                    isSaved={true}
                    isCompared={!isHidden && compareHashes.includes(match.listing_hash)}
                    onToggleSave={onOpenSaveModal}
                    onToggleCompare={(h) => {
                      if (!isHidden) onToggleCompare(h);
                    }}
                    onHover={() => {}}
                    onOpen={(h) => onOpenListing(h)}
                    hideDistance
                  />
                  <PropertyNote agent={agent} listing={match.listing_hash} />
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // Overview: Named Trip Lists Grid with Photo Cover Collages
  return (
    <div className="mx-auto max-w-[1280px] px-4 pb-10 pt-3 sm:px-6 md:pb-28 md:pt-8 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4 md:border-b md:border-[#E8E2D9] md:pb-5">
        <div>
          <h1 className="sr-only font-editorial md:not-sr-only text-2xl font-semibold text-[#231D1A] sm:text-3xl">
            Saved Trip Lists
          </h1>
          <p className="text-sm text-[#6B625C] md:mt-1">
            Group homes you like by trip, and compare up to 3 side by side.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setCreateOpen((o) => !o)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#2B2320] px-4 py-3 text-xs font-semibold text-[#231D1A] transition-colors md:w-auto md:bg-[#2B2320] md:py-2.5 md:text-white md:hover:bg-[#1A1513] active:bg-[#F4EDE4] md:active:bg-[#120E0D] cursor-pointer"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New trip list</span>
        </button>
      </div>

      {/* Inline Create List Form */}
      {createOpen && (
        <form
          onSubmit={handleCreate}
          className="mt-5 flex flex-wrap items-end gap-3 rounded-2xl border border-[#E8E2D9] bg-white p-4 shadow-xs"
        >
          <label className="min-w-[200px] flex-1 text-xs font-semibold text-[#231D1A]">
            Trip list name *
            <input
              type="text"
              required
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Autumn Scotland"
              className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
            />
          </label>
          <label className="min-w-[180px] flex-1 text-xs font-semibold text-[#231D1A]">
            Rough dates note (optional)
            <input
              type="text"
              value={newDatesNote}
              onChange={(e) => setNewDatesNote(e.target.value)}
              placeholder="e.g. Oct 2027 · Long weekend"
              className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
            />
          </label>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
            >
              Create list
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              aria-label="Cancel new trip list"
              className="rounded-xl border border-[#E8E2D9] p-2.5 text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </form>
      )}

      {tripLists.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-[#E8E2D9] bg-white p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F4EDE4] text-[#B86B21]">
            <FolderHeart className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 font-editorial text-lg font-semibold text-[#231D1A]">
            No trip lists yet
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[#6B625C]">
            Create a trip list or tap the heart icon on any stay in Explore to start planning.
          </p>
          <button
            type="button"
            onClick={onExplore}
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
          >
            <Compass className="h-4 w-4" aria-hidden="true" />
            <span>Explore Stays</span>
          </button>
        </div>
      ) : (
        <div
          data-testid="trip-lists-grid"
          className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3"
        >
          {tripLists.map((list) => {
            const collagePhotos = list.listingHashes
              .map((h) => photosByHash[h]?.[0]?.storage_url)
              .filter((u): u is string => Boolean(u))
              .slice(0, 4);

            return (
              <article
                key={list.id}
                className="group flex flex-col overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-[0_2px_8px_rgba(35,29,26,0.04)] transition-all hover:border-[#D4CBC0] hover:shadow-[0_8px_22px_rgba(35,29,26,0.08)]"
              >
                <button
                  type="button"
                  onClick={() => setSelectedListId(list.id)}
                  className="block text-left cursor-pointer"
                >
                  {/* Photo Cover Collage (1, 2, or 2x2 grid) */}
                  <div className="aspect-[16/10] w-full overflow-hidden bg-[#EFECE5]">
                    {collagePhotos.length === 0 ? (
                      <div className="flex h-full w-full items-center justify-center text-[#9A9387]">
                        <FolderHeart className="h-10 w-10" aria-hidden="true" />
                      </div>
                    ) : collagePhotos.length === 1 ? (
                      <PhotoImg
                        storageUrl={collagePhotos[0]}
                        alt={list.name}
                        variant="card"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div
                        className={`grid h-full w-full gap-0.5 bg-white ${
                          collagePhotos.length === 2 ? 'grid-cols-2' : 'grid-cols-2 grid-rows-2'
                        }`}
                      >
                        {collagePhotos.map((url, i) => (
                          <div key={i} className="overflow-hidden bg-[#EFECE5]">
                            <PhotoImg
                              storageUrl={url}
                              alt={`${list.name} cover ${i + 1}`}
                              variant="thumbnail"
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="p-4">
                    <h2 className="font-editorial text-lg font-semibold text-[#231D1A] transition-colors group-hover:text-[#B86B21]">
                      {list.name}
                    </h2>
                    <div className="mt-1 flex items-center gap-2 text-xs text-[#6B625C] tabular-nums">
                      <span>
                        {list.listingHashes.length}{' '}
                        {list.listingHashes.length === 1 ? 'saved stay' : 'saved stays'}
                      </span>
                      {list.datesNote && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{list.datesNote}</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                <div className="mt-auto flex items-center justify-between border-t border-[#F0EAE1] px-4 py-2.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelectedListId(list.id)}
                    className="font-semibold text-[#B86B21] hover:text-[#9A5718] hover:underline cursor-pointer"
                  >
                    Open list
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedListId(list.id);
                        startRename(list);
                      }}
                      aria-label={`Rename ${list.name}`}
                      className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(list.id)}
                      aria-label={`Delete ${list.name}`}
                      className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#FDF2F1] hover:text-[#C83E37] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
