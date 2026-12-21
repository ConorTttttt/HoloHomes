import { ERROR_CODES, errorCodeOf, type ZomeFunctionsV2 } from '../../contracts/bookingAgreementsV2';

// Only expose this capability once the adapter can also read and reconcile v2 bookings.
export type Agreements = {
  [K in keyof ZomeFunctionsV2]: (input: ZomeFunctionsV2[K]['input']) => Promise<ZomeFunctionsV2[K]['output']>;
};

export function feedback(error: unknown) {
  const code = errorCodeOf(error);
  return code
    ? ERROR_CODES[code]
    : 'Could not verify the result. Check your connection and refresh before trying again.';
}
