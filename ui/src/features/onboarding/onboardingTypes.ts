export type ExperiencePreference = 'guest' | 'host' | 'both';

export type OnboardingStepNumber = 1 | 2 | 3 | 4 | 5 | 6;

export interface OnboardingPreferences {
  version: 1;
  completed: boolean;
  skipped: boolean;
  experience: ExperiencePreference;
  completedAt: number | null;
}

export interface OnboardingProgress {
  version: 1;
  currentStep: OnboardingStepNumber;
  interrupted: boolean;
  updatedAt: number | null;
}
