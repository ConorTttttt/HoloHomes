/**
 * Phase A proof of concept, against the real released Unyt hApp on a private local network:
 *   1. a progenitor creates the "HoloHomes Test" network (HHT, 1000 credit, zero fees);
 *   2. two agents join and run the credit check;
 *   3. a genuine mutual-credit payment: guest commits 5 HHT to host, host accepts;
 *   4. an existing library Smart Agreement with locked funds (`lockbox`) is executed:
 *      park 20 → lock 20 → release 20 back, every step a validated RAVE.
 *
 *   node devnet/phase-a-smoke.ts
 */
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cellIdForRole, connectApp, installApp, startLocalConductor } from '../lib/conductor.ts';
import { libraryTemplate, UNYT_HAPP } from '../lib/library.ts';
import { setupTestNetwork } from '../lib/network.ts';
import { b64, UnytClient } from '../lib/transactor.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function retry<T>(what: string, fn: () => Promise<T>, tries = 30, delay = 2000): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await sleep(delay);
    }
  }
  throw new Error(`${what} kept failing: ${String((last as Error)?.message ?? last)}`);
}

const dataDir = mkdtempSync(path.join(process.env.HC_TMP ?? os.tmpdir(), 'hh-unyt-smoke-'));
const conductor = await startLocalConductor({ dataDir, logFile: path.join(dataDir, 'conductor.log') });
console.log('conductor up; data in', dataDir);
try {
  const admin = conductor.admin;
  const [progKey, hostKey, guestKey] = [
    await admin.generateAgentPubKey(),
    await admin.generateAgentPubKey(),
    await admin.generateAgentPubKey(),
  ];
  const properties = { alliance: { progenitor_pubkey: b64(progKey) } };
  const agents: Record<string, UnytClient> = {};
  for (const [name, key] of [['progenitor', progKey], ['host', hostKey], ['guest', guestKey]] as const) {
    const info = await installApp(admin, { appId: `unyt-${name}`, happPath: UNYT_HAPP, agentKey: key, roleProperties: properties });
    console.log(name, b64(key), 'dna', b64(cellIdForRole(info, 'alliance')[0]));
    agents[name] = new UnytClient(await connectApp(admin, conductor.appPort, `unyt-${name}`));
  }
  const { progenitor, host, guest } = agents;

  console.log('init progenitor:', await progenitor.init());
  const setup = await setupTestNetwork(progenitor, { creditLimit: '1000' });
  console.log('network:', setup);

  for (const [name, agent] of Object.entries({ host, guest })) {
    await retry(`${name} init`, () => agent.init());
    await retry(`${name} sees GD`, () => agent.getCurrentGlobalDefinition());
    await retry(`${name} credit check`, () => agent.initiateCreditCheck());
    console.log(name, 'credit limit', await agent.getMyCurrentAppliedCreditLimit(), 'ledger', JSON.stringify(await agent.getLedger()));
  }

  // 3. a genuine payment
  const commitment = await retry('commit', () =>
    guest.createCommitment({ counterparty: hostKey, amount: { '0': '-5' }, note: 'phase A test payment' }),
  );
  console.log('commitment', commitment);
  const accept = await retry('accept', () => host.createAccept(commitment));
  console.log('accept', accept);
  console.log('guest ledger', JSON.stringify(await guest.getLedger()));
  console.log('host ledger', JSON.stringify(await host.getLedger()));

  // 4. existing conditional / locking agreement from the library
  const lockbox = libraryTemplate('lockbox');
  const ct = await guest.createCodeTemplate(lockbox.codeTemplate);
  const ea = await guest.createSmartAgreement({
    ...lockbox.agreements[0],
    code_template_id: b64(ct),
    executor_rules: { AuthorizedExecutor: b64(guestKey) },
  });
  console.log('lockbox agreement', ea);
  await retry('park', () => guest.createParkedSpend({ ea_id: ea, ct_role_id: 'locker_spender', amount: { '0': '20' } }));
  const [r1, r1Hash] = await retry('lock run', () =>
    guest.executeRave({ ea_id: ea, global_definition: setup.globalDefinition, executor_inputs: { unlock: false, payout_amount: '0' } }),
  );
  console.log('lock run', b64(r1Hash), JSON.stringify(r1.output));
  const [r2, r2Hash] = await retry('unlock run', () =>
    guest.executeRave({ ea_id: ea, global_definition: setup.globalDefinition, executor_inputs: { unlock: true } }),
  );
  console.log('unlock run', b64(r2Hash), JSON.stringify(r2.output));
  await retry('collect', () => guest.createReceiptFromRave(r2Hash));
  console.log('guest ledger after lockbox round trip', JSON.stringify(await guest.getLedger()));
  console.log('PHASE A OK');
} finally {
  await conductor.stop();
}
