const KNOWN_REVIEWER_NAMES: Record<string, string> = {
  uhCAkReviewerElena00000000000000000000000001: 'Elena M.',
  uhCAkReviewerLiam000000000000000000000000002: 'Liam K.',
  uhCAkReviewerTomas00000000000000000000000003: 'Tomás R.',
  uhCAkReviewerNadia00000000000000000000000004: 'Nadia S.',
  uhCAkReviewerOwen000000000000000000000000005: 'Owen B.',
  uhCAkReviewerHannah0000000000000000000000006: 'Hannah W.',
};

/**
 * Resolves a human-readable guest display name for a reviewer's Holochain AgentPubKey,
 * keeping raw cryptographic keys tucked into subtle hover tooltips instead of visible copy.
 */
export function resolveReviewerDisplayName(
  agentPubKey: string,
  myAgentPubKey?: string | null,
): string {
  if (myAgentPubKey && agentPubKey === myAgentPubKey) {
    return 'You';
  }
  const known = KNOWN_REVIEWER_NAMES[agentPubKey];
  if (known) return known;

  const embedded = /^uhCAk(?:Reviewer|Guest)([A-Z][a-z]+)/.exec(agentPubKey);
  if (embedded?.[1]) {
    return embedded[1];
  }

  return 'HoloHomes Guest';
}
