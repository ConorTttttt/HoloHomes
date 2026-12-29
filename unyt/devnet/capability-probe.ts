/**
 * Experimental evidence for docs/UNYT_RECOVERY_CAPABILITIES.md: runs each recovery-relevant
 * question against the pinned Unyt release on a private local conductor and prints what the
 * runtime actually did. Nothing here is mocked, and nothing here changes HoloHomes behaviour.
 *
 *   HOLOCHAIN_BIN=/path/to/holochain-0.7.1 HC_TMP=/roomy/disk npm run probe -w unyt
 *
 * Every probe prints PASS/REFUSED with the runtime's own message, so the matrix can cite it.
 */
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authorisePayment, buildEscrowAgreement, escrowHistory, sendEscrowSignal } from '../lib/escrow.ts';
import { startStack, until } from '../lib/stack.ts';
import { b64, raw } from '../lib/transactor.ts';

const DAY = 86_400_000_000;
const dataDir = mkdtempSync(path.join(process.env.HC_TMP ?? os.tmpdir(), 'hh-unyt-probe-'));
const stack = await startStack({ dataDir });
const findings: { probe: string; result: string; detail: string }[] = [];
const note = (probe: string, result: string, detail: unknown) => {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  findings.push({ probe, result, detail: d.slice(0, 400) });
  console.log(`\n[${result}] ${probe}\n    ${d.slice(0, 400)}`);
};
const errText = (e: unknown) => String((e as Error)?.message ?? e);
const attempt = async (probe: string, fn: () => Promise<unknown>) => {
  try {
    note(probe, 'ACCEPTED', await fn());
  } catch (e) {
    note(probe, 'REFUSED', errText(e));
  }
};
const hashOf = (r: unknown) => (r as { signed_action: { hashed: { hash: Uint8Array } } }).signed_action.hashed.hash;

try {
  const recovery = await stack.addParticipant('holohomes-recovery');
  const listing = hashOf(
    await stack.host.hh.call('create_listing', {
      title: 'Probe cottage',
      description: 'capability probe',
      location: { lat: 51.5, lng: -0.12 },
      max_guests: 2,
      nightly_price: 50,
      currency: 'GBP',
      cancellation_policy: 'Flexible',
      property_type: 'Cottage',
    }),
  );
  const checkIn = Math.floor(Date.now() * 1000 / DAY + 12) * DAY;
  const request = hashOf(
    await stack.guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, guests: 1, message: 'probe' }),
  );
  await until('host accepts', async () => stack.host.hh.acceptWithEscrow({ request_hash: request, escrow_service_hash: raw(stack.serviceHash) }).then(() => true));
  const view = await until('guest sees terms', () => stack.guest.hh.getBookingPayment(request));
  const { agreement, spend } = await authorisePayment({ hh: stack.guest.hh, unyt: stack.guest.unyt }, view, stack.service);

  // Q1/Q6: the executor rule is one key. An agreement naming a list is rejected at the serde level.
  await attempt('Q1 create an agreement whose AuthorizedExecutor is a list of two keys', () =>
    stack.guest.unyt.createSmartAgreement({
      ...buildEscrowAgreement(view, stack.codeTemplate),
      title: 'probe two executors',
      executor_rules: { AuthorizedExecutor: [b64(stack.ops.key), b64(recovery.key)] } as never,
    }),
  );

  // Q12/Q10: what each participant can see about outstanding work.
  await until('executor sees the parked spend', async () => {
    const parked = await stack.ops.unyt.call<unknown[]>('get_parked_links_by_ea', raw(agreement));
    return parked.length > 0 ? parked : null;
  }).then(p => note('Q10 executor: get_parked_links_by_ea lists the unconsumed parked spend', 'ACCEPTED', p));
  await attempt('Q10 executor: get_requests_to_execute_agreements (all agreements)', () =>
    stack.ops.unyt.call('get_requests_to_execute_agreements', { input: [] }),
  );
  await attempt('Q10 guest: get_parked_link_standing of own spend before the lock', () =>
    stack.guest.unyt.call('get_parked_link_standing', raw(spend)),
  );
  await attempt('Q10 guest: get_parked_links_by_ea as a non-executor (only links parked to the caller)', () =>
    stack.guest.unyt.call('get_parked_links_by_ea', raw(agreement)),
  );

  // Q2/Q6/Q8: nobody but the authorised executor can produce a RAVE.
  for (const [who, p] of [['guest', stack.guest], ['host', stack.host], ['secondary holohomes-recovery agent', recovery]] as const) {
    await attempt(`Q2/Q6 ${who} executes the escrow agreement`, () =>
      p.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} }),
    );
  }

  // Q9: concurrent execution by the one executor key (two calls in flight at once).
  const runs = await Promise.allSettled(
    [0, 1, 2].map(() => stack.ops.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} })),
  );
  note(
    'Q9 three concurrent execute_rave calls by the executor',
    'OBSERVED',
    runs.map(r => (r.status === 'fulfilled' ? `ok ${((r.value[0].output.computed_values ?? {}) as Record<string, string>).outcome}` : `refused: ${errText(r.reason).slice(0, 160)}`)),
  );
  const v1 = await until('lock visible', () => stack.guest.hh.getBookingPayment(request));
  await until('one RAVE readable by the guest', async () => ((await escrowHistory(stack.guest.unyt, { ...v1, state: { ...v1.state, unyt_agreement: agreement } })).length >= 1 ? true : null));
  const h = await escrowHistory(stack.guest.unyt, { ...v1, state: { ...v1.state, unyt_agreement: agreement } });
  note('Q9/Q13 RAVEs of the agreement, read independently by the guest', 'OBSERVED', h.map(x => ({ outcome: x.outcome, locked: x.locked, problems: x.problems })));
  await attempt('Q10 guest: get_parked_link_standing of own spend after the lock', () => stack.guest.unyt.call('get_parked_link_standing', raw(spend)));

  // Q9/Q11: a second run with nothing new is refused by the script; the spend cannot be reused.
  await attempt('Q11 executor re-runs with nothing new parked', () =>
    stack.ops.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} }),
  );

  // Q3/Q5: the agreement-state-dependent paths; a signal the agreement ignores in this phase.
  const locked = { ...v1, state: { ...v1.state, unyt_agreement: agreement } };
  await sendEscrowSignal({ hh: stack.guest.hh, unyt: stack.guest.unyt }, locked, 'dispute', 'probe');
  await attempt('Q2/Q5 guest executes after a dispute signal (state-dependent authority?)', () =>
    stack.guest.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: { resolution_host_amount: '0' } }),
  );

  // Q7: an "update" of the agreement naming a new executor is a new entry, so a new ea_id.
  let updated: string | null = null;
  await attempt('Q7 guest updates the agreement to name the recovery agent as executor', async () => {
    updated = await stack.guest.unyt.call<string>('update_smart_agreement', {
      previous_smart_agreement_hash: raw(agreement),
      updated_smart_agreement: {
        tags: [],
        permissions: { Default: null },
        ...buildEscrowAgreement(view, stack.codeTemplate),
        executor_rules: { AuthorizedExecutor: b64(recovery.key) },
      },
    });
    return updated;
  });
  if (updated) {
    await attempt('Q7 recovery agent executes the UPDATED agreement (new ea_id): does it see the lock?', () =>
      recovery.unyt.executeRave({ ea_id: updated!, global_definition: stack.network.globalDefinition, executor_inputs: { resolution_host_amount: '0' } }),
    );
    await attempt('Q7 recovery agent executes the ORIGINAL agreement after the update', () =>
      recovery.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: { resolution_host_amount: '0' } }),
    );
  }

  // Q4/Q5: the time source the script sees, against the conductor clock.
  const before = Date.now();
  const [rave] = await stack.ops.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} }).catch(e => [null, errText(e)] as never);
  note('Q4 executed_timestamp of an executor run vs. wall clock', 'OBSERVED', rave ? { executed_at: (rave.output.computed_values as Record<string, string>)?.executed_at, wall: new Date(before).toISOString() } : 'no-op run refused (expected while disputed with no award)');
} finally {
  console.log('\n=== summary ===');
  for (const f of findings) console.log(`${f.result.padEnd(9)} ${f.probe}`);
  await stack.stop();
}
