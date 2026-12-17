export type ExperiencePreference = 'guest' | 'host' | 'both';

export interface OnboardingPreferences {
  version: 1;
  completed: boolean;
  skipped: boolean;
  experience: ExperiencePreference;
  completedAt: number | null;
}
