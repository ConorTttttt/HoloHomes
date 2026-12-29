import assert from 'node:assert/strict';
import test from 'node:test';
import { NETWORK_HEALTH_MAX_BACKOFF_MS, NETWORK_HEALTH_POLL_MS, networkHealthDelay } from './useLauncherNetworkHealth';

test('network health polling backs off when the launcher does not answer, bounded', () => {
  assert.equal(networkHealthDelay(0), NETWORK_HEALTH_POLL_MS);
  assert.equal(networkHealthDelay(1), 10_000);
  assert.equal(networkHealthDelay(2), 20_000);
  assert.equal(networkHealthDelay(3), NETWORK_HEALTH_MAX_BACKOFF_MS);
  assert.equal(networkHealthDelay(50), NETWORK_HEALTH_MAX_BACKOFF_MS);
});
