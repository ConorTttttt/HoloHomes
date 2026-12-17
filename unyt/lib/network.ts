/**
 * Node-only: stands up the "HoloHomes Test" Unyt network from its progenitor, the way the Unyt
 * app's own setup wizard and sweettests do (`smart_agreement_library.rs::
 * setup_global_definition_with_migration_window`, `global-init-wizard.ts`):
 *
 *  1. publish `__system_credit_limit_computation` with a Fixed credit limit — this is Unyt's
 *     mutual-credit issuance: every agent may spend down to −limit; nobody is "given" a balance;
 *  2. publish `__system_transaction_fee_collection` with the progenitor as its authorized executor
 *     (the DNA refuses a network whose fee agreement names no collector);
 *  3. write the GlobalDefinition, creating one HHT unit per fiat currency a listing can be priced
 *     in (HHT-GBP is the base unit "0", HHT-EUR "1", HHT-USD "2") with **no fee terms** and an
 *     empty `unit_fees` list, so transactions on this network carry zero fees.
 *
 * One unit per currency keeps balances honest: 1 HHT-EUR is quoted as 1 EUR and 1 HHT-GBP as
 * 1 GBP, and a ledger holds each separately, so value in one currency never passes for another.
 */
import { libraryTemplate } from './library.ts';
import { b64, type B64, type UnytClient, type UnitMap } from './transactor.ts';

export type EscrowFiat = 'GBP' | 'EUR' | 'USD';

const hhtUnit = (fiat: EscrowFiat, color: string) => ({
  unit_type: { MonetaryUnit: { precision: 6, is_external: false } },
  unit_symbol: `HHT-${fiat}`,
  unit_name: `HoloHomes Test Credits (${fiat})`,
  unit_description: `Test credits for the HoloHomes demo network, quoted at 1 HHT-${fiat} = 1 ${fiat}. No real monetary value.`,
  unit_color: color,
});

/**
 * The network's units, in GlobalDefinition order: Unyt numbers units by their position, so the
 * first (HHT-GBP) is the base unit "0". `index` is the unit-map key escrows pay and lock in.
 */
export const HHT_UNITS: { fiat: EscrowFiat; currency: string; index: string; definition: ReturnType<typeof hhtUnit> }[] = [
  { fiat: 'GBP', currency: 'HHT-GBP', index: '0', definition: hhtUnit('GBP', '#0f766e') },
  { fiat: 'EUR', currency: 'HHT-EUR', index: '1', definition: hhtUnit('EUR', '#1d4ed8') },
  { fiat: 'USD', currency: 'HHT-USD', index: '2', definition: hhtUnit('USD', '#b45309') },
];

/** The HHT unit for a listing currency, or undefined if escrow does not support it (e.g. HF). */
export const hhtUnitFor = (fiat: string) => HHT_UNITS.find(u => u.fiat === fiat);

export interface NetworkSetupOptions {
  /** Spending capacity every agent receives from the credit check, in each HHT unit. */
  creditLimit: string;
  /** How long the GlobalDefinition stays in force before it must be re-written. */
  windowDays?: number;
  /**
   * The agent allowed to publish conversion sheets (Unyt validation refuses anyone else).
   * DEMO: the HoloHomes Test oracle prices HOT from CoinGecko as a stand-in for HoloFuel.
   * TODO(release): use Holo's actual HoloFuel pricing oracle.
   */
  pricingOracle?: Uint8Array | B64 | null;
}

export interface NetworkSetup {
  globalDefinition: B64;
  creditLimitAgreement: B64;
  feeAgreement: B64;
}

async function publishLibraryAgreement(
  progenitor: UnytClient,
  title: string,
  edit: (agreement: ReturnType<typeof libraryTemplate>['agreements'][number]) => void,
): Promise<B64> {
  const template = libraryTemplate(title);
  const codeTemplateId = await progenitor.createCodeTemplate(template.codeTemplate);
  const agreement = structuredClone(template.agreements[0]);
  edit(agreement);
  return progenitor.createSmartAgreement({ ...agreement, code_template_id: b64(codeTemplateId) });
}

export async function setupTestNetwork(progenitor: UnytClient, opts: NetworkSetupOptions): Promise<NetworkSetup> {
  const me = b64(progenitor.myPubKey);
  const limit: UnitMap = Object.fromEntries(HHT_UNITS.map(u => [u.index, opts.creditLimit]));

  const creditLimitAgreement = await publishLibraryAgreement(progenitor, '__system_credit_limit_computation', a => {
    a.title = 'HoloHomes Test: credit check';
    a.input_rules = a.input_rules.map(rule =>
      rule.name === 'credit_limit' ? { name: 'credit_limit', instruction: { Fixed: limit } } : rule,
    );
  });
  const feeAgreement = await publishLibraryAgreement(progenitor, '__system_transaction_fee_collection', a => {
    a.title = 'HoloHomes Test: collect fee';
    a.executor_rules = { AuthorizedExecutor: me };
  });

  // Backdated 10 minutes for clock skew, exactly as the Unyt wizard does.
  const now = (Date.now() - 10 * 60 * 1000) * 1000;
  const windowMicros = (opts.windowDays ?? 180) * 24 * 60 * 60 * 1_000_000;

  const globalDefinition = await progenitor.call<B64>('initialize_global_definition', {
    global_definition: {
      lane_def: {
        effective_start_date: now,
        expiration_date: now + windowMicros,
        special_agents: {
          bridging_agent: { pub_key: me, address_book_data: {} },
          reserver: null,
          ops_accounts: [],
          service_infrastructure_account: null,
          unit_issuers: {},
        },
        rave_agreements: {
          credit_limit_adjustment: null,
          bridging_agreement: null,
          proof_of_service: creditLimitAgreement,
        },
        additional_special_agents: [],
        additional_rave_agreements: [],
      },
      oracles: { pricing_oracle: opts.pricingOracle ? b64(opts.pricingOracle) : null },
      system_rave_agreements: {
        compute_credit_limit: creditLimitAgreement,
        compute_transaction_fee: { agreement: feeAgreement, unit_fees: [] },
      },
      unit_recovery: null,
    },
    new_unit_definitions: HHT_UNITS.map(u => ({ definition: u.definition, fee: null })),
  });

  return { globalDefinition: b64(globalDefinition), creditLimitAgreement, feeAgreement };
}
