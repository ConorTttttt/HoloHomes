/**
 * Whether this installation's HoloHomes app has a usable shared-media cell (docs/MEDIA_LAUNCHER_INTERFACE.md).
 *
 * - `present`: the app has the `media` role, and its DNA is the one the joined community expects (or the
 *   launcher gave no expectation, e.g. hc-spin);
 * - `absent`: the app was installed without the media role (rentals-only bundle, or before media);
 * - `incompatible`: the media cell is another media DNA (another version or another network seed). It is
 *   never used, and nothing is reinstalled: photos stay on this device, bookings are unaffected.
 */
import { encodeHashToBase64 } from '@holochain/client';

export type MediaRoleCondition = 'present' | 'absent' | 'incompatible';

let expectedMediaDnaHash: string | null = null;

/** Set by the standalone launcher session: the media cell DNA hash of the joined community. */
export function setExpectedMediaDnaHash(dnaHash: string | null): void {
  expectedMediaDnaHash = dnaHash;
}

export function getExpectedMediaDnaHash(): string | null {
  return expectedMediaDnaHash;
}

type CellInfoLike = Record<string, Array<{ type: string; value?: { cell_id?: [Uint8Array, Uint8Array] } }>> | undefined;

export function mediaRoleCondition(
  cellInfo: CellInfoLike,
  expected: string | null = expectedMediaDnaHash,
): { condition: MediaRoleCondition; dnaHash: string | null } {
  const cells = cellInfo?.media;
  if (!cells || cells.length === 0) return { condition: 'absent', dnaHash: null };
  const provisioned = cells.find((c) => c.type === 'provisioned' && c.value?.cell_id);
  if (!provisioned?.value?.cell_id) return { condition: 'absent', dnaHash: null };
  const dnaHash = encodeHashToBase64(provisioned.value.cell_id[0]);
  if (expected && dnaHash !== expected) return { condition: 'incompatible', dnaHash };
  return { condition: 'present', dnaHash };
}
