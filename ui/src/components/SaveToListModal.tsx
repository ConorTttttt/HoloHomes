import { useState } from 'react';
import { Check, FolderHeart, Plus, X } from 'lucide-react';
import { PhotoImg } from './PhotoImg';
import type { ActionHash, ListingPhoto, SavedTripList } from '../adapters/HoloHomesAdapter';

type SaveToListModalProps = {
  open: boolean;
  listingHash: ActionHash | null;
  listingTitle: string;
  tripLists: SavedTripList[];
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  onToggleInList: (listId: string, listingHash: ActionHash) => Promise<void>;
  onCreateListAndAdd: (name: string, datesNote: string | undefined, listingHash: ActionHash) => Promise<void>;
  onClose: () => void;
};

export function SaveToListModal({
  open,
  listingHash,
  listingTitle,
  tripLists,
  photosByHash,
  onToggleInList,
  onCreateListAndAdd,
  onClose,
}: SaveToListModalProps) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDatesNote, setNewDatesNote] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open || !listingHash) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    try {
      await onCreateListAndAdd(newName.trim(), newDatesNote.trim() || undefined, listingHash);
      setNewName('');
      setNewDatesNote('');
      setCreating(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="save-to-list-title"
      data-testid="save-to-list-modal"
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-[#E8E2D9] bg-white shadow-2xl sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E8E2D9] px-5 py-4">
          <div className="min-w-0 pr-3">
            <h2 id="save-to-list-title" className="font-editorial text-lg font-semibold text-[#231D1A]">
              Save to trip list
            </h2>
            <p className="mt-0.5 truncate text-xs text-[#6B625C]">{listingTitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close save to list dialog"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Trip Lists */}
        <div className="flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
          {tripLists.map((list) => {
            const isInList = list.listingHashes.includes(listingHash);
            const coverHash = list.listingHashes[0];
            const coverUrl = coverHash ? photosByHash[coverHash]?.[0]?.storage_url ?? '' : '';
            return (
              <button
                key={list.id}
                type="button"
                disabled={busy}
                onClick={() => void onToggleInList(list.id, listingHash)}
                aria-pressed={isInList}
                className={`flex w-full items-center gap-3 rounded-2xl border p-2.5 text-left transition-colors cursor-pointer ${
                  isInList
                    ? 'border-[#2B2320] bg-[#F4EDE4]/70'
                    : 'border-[#E8E2D9] bg-white hover:border-[#D4CBC0]'
                }`}
              >
                <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#EFECE5]">
                  {coverUrl ? (
                    <PhotoImg
                      storageUrl={coverUrl}
                      alt={list.name}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <FolderHeart className="h-5 w-5 text-[#6B625C]" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-[#231D1A]">{list.name}</div>
                  <div className="truncate text-xs text-[#6B625C] tabular-nums">
                    {list.listingHashes.length}{' '}
                    {list.listingHashes.length === 1 ? 'stay' : 'stays'}
                    {list.datesNote ? ` · ${list.datesNote}` : ''}
                  </div>
                </div>
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    isInList
                      ? 'border-[#B86B21] bg-[#B86B21] text-white'
                      : 'border-[#D4CBC0] bg-white text-transparent'
                  }`}
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </button>
            );
          })}

          {creating && (
            <form
              onSubmit={handleCreate}
              className="space-y-3 rounded-2xl border border-[#B86B21]/30 bg-[#F4EDE4]/65 p-3.5"
            >
              <label className="block text-xs font-semibold text-[#231D1A]">
                Trip list name *
                <input
                  type="text"
                  required
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Summer Portugal"
                  className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                />
              </label>
              <label className="block text-xs font-semibold text-[#231D1A]">
                Rough dates (optional)
                <input
                  type="text"
                  value={newDatesNote}
                  onChange={(e) => setNewDatesNote(e.target.value)}
                  placeholder="e.g. Jul 2027 · 1 week"
                  className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                />
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="rounded-xl border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !newName.trim()}
                  className="rounded-xl bg-[#2B2320] px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:opacity-50 cursor-pointer"
                >
                  Create & Save
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex items-center justify-between border-t border-[#E8E2D9] bg-white px-5 py-3.5">
          {!creating ? (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#231D1A] hover:text-[#B86B21] cursor-pointer"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Create new trip list</span>
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
