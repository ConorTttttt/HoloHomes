/**
 * Thin, typed wrappers over the Unyt `transactor` zome (role `alliance`) of the released
 * `unyt.happ`. Works with any `@holochain/client` AppClient, in Node or in the browser.
 *
 * Every extern name and payload shape below was taken from the public unyt-app source
 * (`dnas/alliance/zomes/coordinator/transactor/src/externs/**`, `crates/rave_engine/src/types/**`)
 * at the commit the pinned release was built from, and exercised against that release by
 * `unyt/test/live/*.test.ts`. Hash-typed fields accept base64 strings where the Rust type is
 * `ActionHashB64`/`AgentPubKeyB64`, and raw bytes where it is `ActionHash`/`AgentPubKey`.
 */
import {
  decodeHashFromBase64,
  encodeHashToBase64,
  type ActionHash,
  type AgentPubKey,
  type AppClient,
} from '@holochain/client';
import { encode as msgpackEncode } from '@msgpack/msgpack';

export const UNYT_ROLE = 'alliance';
export const UNYT_ZOME = 'transactor';

/** A unit map: unit index ("0" is the network's base unit) → exact decimal amount string. */
export type UnitMap = Record<string, string>;

export type B64 = string;

export const b64 = (hash: Uint8Array | B64): B64 => (typeof hash === 'string' ? hash : encodeHashToBase64(hash));
export const raw = (hash: Uint8Array | B64): Uint8Array =>
  typeof hash === 'string' ? decodeHashFromBase64(hash) : hash;

export type RoleQualification = { Any: null } | { Authorized: B64[] };
export type ExecutorRules = { Any: null } | { AuthorizedExecutor: B64 };
export type Instruction =
  | { Fixed: unknown }
  | 'ExecutorProvided'
  | { ExecutorProvided: null }
  | { ProvidedBy: string }
  | { Custom: 'GetPreviousExecution' | string };

export interface InputRule {
  name: string;
  instruction: Instruction;
}

export interface AgreementRole {
  ct_role_id: string;
  display_name?: string;
  description?: string;
  qualification: RoleQualification;
}

export interface SmartAgreementInput {
  title: string;
  code_template_id: B64;
  input_rules: InputRule[];
  roles: AgreementRole[];
  executor_rules: ExecutorRules;
  tags?: unknown[];
  permissions?: unknown;
}

export interface CodeTemplateInput {
  title: string;
  execution_code: string;
  runtime_input_signature: unknown;
  output_signature: unknown;
  agreement_definition_input: unknown;
  one_time_run: boolean;
  aggregate_execution: boolean;
  tags?: unknown[];
  permissions?: unknown;
}

export interface Allocation {
  receiver: AgentPubKey | B64;
  amounts: UnitMap;
  sources: (ActionHash | B64)[];
}

export interface RaveOutput {
  unyt_allocation?: Allocation[] | null;
  locked?: UnitMap | null;
  carryover?: unknown;
  credit_limit?: UnitMap | null;
  computed_values?: unknown;
}

export interface Rave {
  smart_agreement?: ActionHash | B64;
  executor?: AgentPubKey;
  output: RaveOutput;
  executed_timestamp?: number;
  [key: string]: unknown;
}

export class UnytClient {
  readonly client: AppClient;
  readonly roleName: string;

  constructor(client: AppClient, roleName: string = UNYT_ROLE) {
    this.client = client;
    this.roleName = roleName;
  }

  call<T>(fn_name: string, payload: unknown = null): Promise<T> {
    return this.client.callZome({ role_name: this.roleName, zome_name: UNYT_ZOME, fn_name, payload }) as Promise<T>;
  }

  get myPubKey(): AgentPubKey {
    return this.client.myPubKey;
  }

  /** Registers the agent on the network (writes its `InitAgent` link). Idempotent. */
  init(): Promise<string> {
    return this.call('init', null);
  }

  whoami(): Promise<AgentPubKey> {
    return this.call('whoami', null);
  }

  getLedger(): Promise<Ledger> {
    return this.call('get_ledger', null);
  }

  /** Runs the network's credit-limit agreement for this agent. */
  initiateCreditCheck(): Promise<void> {
    return this.call('initiate_credit_check', []);
  }

  getMyCurrentAppliedCreditLimit(): Promise<UnitMap> {
    return this.call('get_my_current_applied_credit_limit', { input: [] });
  }

  getCurrentGlobalDefinition(): Promise<{ id: ActionHash | B64; [k: string]: unknown }> {
    return this.call('get_current_global_definition', null);
  }

  createCodeTemplate(input: CodeTemplateInput): Promise<B64> {
    return this.call('create_code_template', {
      title: input.title,
      tags: input.tags ?? [],
      one_time_run: input.one_time_run,
      aggregate_execution: input.aggregate_execution,
      agreement_definition_input: input.agreement_definition_input,
      runtime_input_signature: input.runtime_input_signature,
      output_signature: input.output_signature,
      // The DNA stores the Rhai source msgpack-encoded, exactly as the Unyt UI sends it.
      execution_code: msgpackEncode(input.execution_code),
      permissions: input.permissions ?? { Default: null },
    });
  }

  createSmartAgreement(input: SmartAgreementInput): Promise<B64> {
    return this.call('create_smart_agreement', {
      tags: [],
      permissions: { Default: null },
      ...input,
    });
  }

  getSmartAgreement(hash: ActionHash | B64): Promise<SmartAgreementExt> {
    return this.call('get_smart_agreement', raw(hash));
  }

  /** Parks a spend of this agent's funds/credit on an agreement, for its executor to run. */
  createParkedSpend(input: {
    ea_id: ActionHash | B64;
    ct_role_id: string;
    amount: UnitMap;
    executor?: AgentPubKey | B64 | null;
    spender_payload?: unknown;
  }): Promise<B64> {
    return this.call('create_parked_spend', {
      ea_id: raw(input.ea_id),
      executor: input.executor ? raw(input.executor) : null,
      ct_role_id: input.ct_role_id,
      amount: input.amount,
      spender_payload: input.spender_payload ?? {},
      lane_definitions: [],
    });
  }

  /** Parks a signed data item (no funds) on an agreement under a `ParkedData` role. */
  createParkedData(input: {
    ea_id: ActionHash | B64;
    ct_role_id: string;
    data: unknown;
    executor?: AgentPubKey | B64 | null;
    consumed?: boolean;
  }): Promise<[ActionHash, AgentPubKey]> {
    return this.call('create_parked_link', {
      ea_id: raw(input.ea_id),
      executor: input.executor ? raw(input.executor) : null,
      parked_link_type: {
        ParkedData: [{ ct_role_id: input.ct_role_id, payload: input.data, amount: null }, input.consumed ?? true],
      },
    });
  }

  /** Executes an agreement as this agent. Returns the RAVE and its action hash. */
  executeRave(input: {
    ea_id: ActionHash | B64;
    global_definition: ActionHash | B64;
    executor_inputs: unknown;
  }): Promise<[Rave, ActionHash]> {
    return this.call('execute_rave', {
      ea_id: raw(input.ea_id),
      global_definition: raw(input.global_definition),
      executor_inputs: input.executor_inputs,
      lane_definitions: [],
      links: [],
      strategy: 'Local',
    });
  }

  getTransaction(hash: ActionHash | B64): Promise<UnytTransaction> {
    return this.call('get_transaction', b64(hash));
  }

  /** RAVEs that allocated funds to this agent and that it has not yet collected. */
  getIncomingRaves(): Promise<UnytTransaction[]> {
    return this.call('get_incoming_raves', null);
  }

  /** Collects this agent's allocation from a RAVE into its ledger. */
  createReceiptFromRave(raveHash: ActionHash | B64, note?: string): Promise<B64> {
    return this.call('create_receipt_from_rave', { hash: b64(raveHash), note: note ?? null });
  }

  /** A plain mutual-credit payment of `amount` to `counterparty` (negative = we pay). */
  createCommitment(input: { counterparty: AgentPubKey | B64; amount: UnitMap; note?: string }): Promise<B64> {
    return this.call('create_commitment', {
      counterparty: b64(input.counterparty),
      amount: input.amount,
      note: input.note ?? null,
      lane_definitions: [],
    });
  }

  createAccept(commitment: B64, note?: string): Promise<B64> {
    return this.call('create_accept', { commitment, note: note ?? null });
  }

  getActionableTransactions(): Promise<Actionable> {
    return this.call('get_actionable_transactions', {});
  }

  getHistory(perPage = 50, highBoundary: number | null = null): Promise<unknown> {
    return this.call('get_history', { high_boundary: highBoundary, per_page: perPage });
  }
}

/** The ledger as `get_ledger` returns it. Amounts are exact decimal strings. */
export interface Ledger {
  balance: UnitMap;
  [key: string]: unknown;
}

export interface UnytTransaction {
  id: B64;
  author?: AgentPubKey;
  amount?: UnitMap;
  status?: unknown;
  transaction_type?: unknown;
  details?: unknown;
  [key: string]: unknown;
}

export interface Actionable {
  [key: string]: unknown;
}

export interface SmartAgreementExt {
  id: B64;
  title: string;
  code_template_id: B64 | ActionHash;
  input_rules: InputRule[];
  roles: AgreementRole[];
  executor_rules: ExecutorRules;
  [key: string]: unknown;
}

// ── Exact decimal arithmetic for amounts (never floating point) ─────────────

const SCALE = 6; // HHT is a MonetaryUnit with precision 6

/** Parses an amount string into integer micro-units. Throws on anything that isn't a plain decimal. */
export function toMicros(amount: string): bigint {
  const match = /^(-)?(\d+)(?:\.(\d{1,6}))?$/.exec(amount.trim());
  if (!match) throw new Error(`not an exact amount with at most ${SCALE} decimals: ${JSON.stringify(amount)}`);
  const [, sign, whole, frac = ''] = match;
  const micros = BigInt(whole) * 10n ** BigInt(SCALE) + BigInt(frac.padEnd(SCALE, '0'));
  return sign ? -micros : micros;
}

export function fromMicros(micros: bigint): string {
  const sign = micros < 0n ? '-' : '';
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / 10n ** BigInt(SCALE);
  const frac = (abs % 10n ** BigInt(SCALE)).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${sign}${whole}${frac ? `.${frac}` : ''}`;
}

export const addAmounts = (...xs: string[]): string => fromMicros(xs.reduce((acc, x) => acc + toMicros(x), 0n));
export const subAmounts = (a: string, b: string): string => fromMicros(toMicros(a) - toMicros(b));
export const amountEq = (a: string | undefined | null, b: string | undefined | null): boolean =>
  toMicros(a ?? '0') === toMicros(b ?? '0');

/** The base-unit amount (index "0") of a unit map, or "0". */
export const base = (units: UnitMap | null | undefined): string => units?.['0'] ?? '0';

/** The amount of one unit (by index) in a unit map, or "0". */
export const unitAmount = (units: UnitMap | null | undefined, unit: string | number): string => units?.[String(unit)] ?? '0';
