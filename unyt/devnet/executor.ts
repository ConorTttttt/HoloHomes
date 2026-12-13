/**
 * The HoloHomes test executor as its own process, attached to a running devnet as the
 * holohomes-ops agent. Use it to show executor outages and recovery: stop it, make payments,
 * start it again — it reconciles from Unyt and carries on.
 *
 *   npm run devnet -w unyt -- --no-executor      # in one terminal
 *   npm run executor -w unyt                     # in another; Ctrl-C and re-run at will
 *   npm run executor -w unyt -- --resolve <booking> <host-amount>   # settle a dispute once
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { connectAdmin, connectApp } from '../lib/conductor.ts';
import { HoloHomesClient, runExecutorPass, type EscrowService } from '../lib/escrow.ts';
import { executorLoop } from '../lib/executor-loop.ts';
import { UNYT_DIR } from '../lib/library.ts';
import { raw, UnytClient } from '../lib/transactor.ts';

const devnet = JSON.parse(readFileSync(path.join(UNYT_DIR, '.devnet', 'devnet.json'), 'utf8'));
const admin = await connectAdmin(devnet.adminPort);
const hh = new HoloHomesClient(await connectApp(admin, devnet.appPort, 'holohomes-holohomes-ops'));
const unyt = new UnytClient(await connectApp(admin, devnet.appPort, 'unyt-holohomes-ops'));
const services = await hh.getEscrowServices();
const view = services.find(s => s.service.code_template === devnet.network.codeTemplate);
if (!view) throw new Error('the devnet EscrowService is not visible yet; is the devnet running?');
const service: EscrowService = view.service;
const log = (m: string) => console.log(`[executor] ${m}`);

const resolve = process.argv.indexOf('--resolve');
if (resolve > 0) {
  const [booking, amount] = process.argv.slice(resolve + 1, resolve + 3);
  if (!booking || !amount) throw new Error('usage: --resolve <booking request hash> <host amount in HHT>');
  raw(booking); // validates the hash
  const results = await runExecutorPass({ hh, unyt, service, log }, { resolutions: new Map([[booking, amount]]) });
  console.log(results);
  process.exit(0);
}

log(`running as ${devnet.network.executor} (trusted test executor). Ctrl-C to stop.`);
const abort = new AbortController();
process.on('SIGINT', () => {
  abort.abort();
  process.exit(0);
});
await executorLoop({ hh, unyt, service, log }, { signal: abort.signal });
