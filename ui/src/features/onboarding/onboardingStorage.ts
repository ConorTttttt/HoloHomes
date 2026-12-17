import type { ExperiencePreference, OnboardingPreferences } from './onboardingTypes';

const STORAGE_PREFIX = 'holohomes:onboarding:v1:';

export function defaultOnboardingPreferences(): OnboardingPreferences {
  return {
    version: 1,
    completed: false,
    skipped: false,
    experience: 'both',
    completedAt: null,
  };
}

function isValidExperience(val: unknown): val is ExperiencePreference {
  return val === 'guest' || val === 'host' || val === 'both';
}

function storageKeyForAgent(agentKey: string): string {
  return `${STORAGE_PREFIX}${agentKey || 'default'}`;
}

/**
 * Loads non-sensitive onboarding preferences for the given agent.
 * Never reads or stores keys, tokens, or credentials.
 */
export function loadOnboardingPreferences(
  agentKey: string,
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): OnboardingPreferences {
  if (!storage || !agentKey) return defaultOnboardingPreferences();
  try {
    const raw = storage.getItem(storageKeyForAgent(agentKey));
    if (!raw) return defaultOnboardingPreferences();
    const parsed = JSON.parse(raw) as Partial<OnboardingPreferences>;
    if (!parsed || typeof parsed !== 'object') return defaultOnboardingPreferences();
    return {
      version: 1,
      completed: Boolean(parsed.completed),
      skipped: Boolean(parsed.skipped),
      experience: isValidExperience(parsed.experience) ? parsed.experience : 'both',
      completedAt:
        typeof parsed.completedAt === 'number' && Number.isFinite(parsed.completedAt)
          ? parsed.completedAt
          : null,
    };
  } catch {
    return defaultOnboardingPreferences();
  }
}

/**
 * Persists only non-sensitive onboarding UI preferences (whitelisted fields).
 */
export function saveOnboardingPreferences(
  agentKey: string,
  prefs: OnboardingPreferences,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): OnboardingPreferences {
  const sanitized: OnboardingPreferences = {
    version: 1,
    completed: Boolean(prefs.completed),
    skipped: Boolean(prefs.skipped),
    experience: isValidExperience(prefs.experience) ? prefs.experience : 'both',
    completedAt:
      typeof prefs.completedAt === 'number' && Number.isFinite(prefs.completedAt)
        ? prefs.completedAt
        : null,
  };
  if (storage && agentKey) {
    try {
      storage.setItem(storageKeyForAgent(agentKey), JSON.stringify(sanitized));
    } catch {
      // Ignore storage quota errors
    }
  }
  return sanitized;
}

export function resetOnboardingPreferences(
  agentKey: string,
  storage: Pick<Storage, 'removeItem'> | null = typeof window !== 'undefined' ? window.localStorage : null,
): OnboardingPreferences {
  if (storage && agentKey) {
    try {
      storage.removeItem(storageKeyForAgent(agentKey));
    } catch {
      // Ignore storage errors
    }
  }
  return defaultOnboardingPreferences();
}

export function shouldShowOnboarding(prefs: OnboardingPreferences): boolean {
  return !prefs.completed && !prefs.skipped;
}
