import { useState } from 'react';

// Kept out of the adapter, listing and message objects. The profile owner can read browser storage.
export function noteKey(agent: string, listing: string) {
  return JSON.stringify(['hh.private-note.v1', agent, listing]);
}

export function PropertyNote({
  agent,
  listing,
  readOnly = false,
}: {
  agent: string;
  listing: string;
  readOnly?: boolean;
}) {
  // Callers key this component by identity and listing so drafts cannot cross accounts.
  const key = noteKey(agent, listing);
  const [note, setNote] = useState(() => {
    try {
      return localStorage.getItem(key) ?? '';
    } catch {
      return null;
    }
  });
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState(false);
  if (!agent) return null;
  if (note === null) return <p>Private notes unavailable on this device.</p>;
  if (readOnly) return <p className="whitespace-pre-wrap wrap-anywhere">{note || '—'}</p>;
  function store(value: string) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      setNote(value);
      setDraft(undefined);
      setError(false);
    } catch {
      setError(true);
    }
  }
  return (
    <div className="rounded-xl bg-[#F4EDE4] p-3 text-xs text-[#4A423D]">
      <div className="flex items-center justify-between gap-2">
        <strong>Private note</strong>
        {draft === undefined && (
          <button className="underline" onClick={() => setDraft(note ?? '')}>
            {note ? 'Edit note' : 'Add note'}
          </button>
        )}
      </div>
      {draft === undefined ? (
        note && <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{note}</p>
      ) : (
        <>
          <textarea
            className="mt-2 w-full rounded-lg bg-white p-2 text-sm"
            aria-label="Private note"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={2000}
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <p>Only on this device. Anyone with access to this browser profile can read it.</p>
          <div className="mt-2 flex gap-3">
            <button
              className="rounded-lg bg-[#2B2320] px-3 py-2 text-white disabled:opacity-50"
              disabled={!draft.trim()}
              onClick={() => store(draft.trim())}
            >
              Save note
            </button>
            <button
              onClick={() => {
                setDraft(undefined);
                setError(false);
              }}
            >
              Cancel
            </button>
            {note && (
              <button className="ml-auto text-[#9C342D]" onClick={() => store('')}>
                Delete note
              </button>
            )}
          </div>
        </>
      )}
      {error && <p role="alert">Could not update the note. Check device storage.</p>}
    </div>
  );
}
