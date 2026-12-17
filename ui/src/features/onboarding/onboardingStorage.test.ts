import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultOnboardingPreferences,
  loadOnboardingPreferences,
  resetOnboardingPreferences,
  saveOnboardingPreferences,
  shouldShowOnboarding,
} from './onboardingStorage';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('onboarding preferences persist per agent without sensitive credentials', () => {
  const storage = createMemoryStorage();
  const agentA = 'uhCAkAgentOne';
  const agentB = 'uhCAkAgentTwo';

  const initial = loadOnboardingPreferences(agentA, storage);
  assert.equal(shouldShowOnboarding(initial), true);
  assert.equal(initial.experience, 'both');

  saveOnboardingPreferences(
    agentA,
    {
      version: 1,
      completed: true,
      skipped: false,
      experience: 'host',
      completedAt: 1700000000000,
    },
    storage,
  );

  const loadedA = loadOnboardingPreferences(agentA, storage);
  assert.equal(loadedA.completed, true);
  assert.equal(loadedA.experience, 'host');
  assert.equal(shouldShowOnboarding(loadedA), false);

  // Agent B remains independent
  const loadedB = loadOnboardingPreferences(agentB, storage);
  assert.equal(shouldShowOnboarding(loadedB), true);

  // Ensure only whitelisted keys are persisted
  const rawSaved = storage.getItem(`holohomes:onboarding:v1:${agentA}`)!;
  const parsedKeys = Object.keys(JSON.parse(rawSaved)).sort();
  assert.deepEqual(parsedKeys, ['completed', 'completedAt', 'experience', 'skipped', 'version']);

  // Reset allows onboarding to be reopened cleanly
  const reset = resetOnboardingPreferences(agentA, storage);
  assert.deepEqual(reset, defaultOnboardingPreferences());
  assert.equal(shouldShowOnboarding(loadOnboardingPreferences(agentA, storage)), true);
});

test('loadOnboardingPreferences recovers cleanly from corrupted storage', () => {
  const storage = createMemoryStorage();
  storage.setItem('holohomes:onboarding:v1:uhCAkCorrupt', '{not-valid-json');
  const prefs = loadOnboardingPreferences('uhCAkCorrupt', storage);
  assert.deepEqual(prefs, defaultOnboardingPreferences());
});
