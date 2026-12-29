/**
 * Node-only: loads an Agreement Code Template directory in the smart_agreement_library layout
 * (execution_code.rhai + the four JSON files + agreements/) into create_code_template /
 * create_smart_agreement payloads. Mirrors unyt_cli's `LoadedTemplate`.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CodeTemplateInput, SmartAgreementInput } from './transactor.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UNYT_DIR = path.resolve(HERE, '..');
export const VENDOR_DIR = path.join(UNYT_DIR, 'vendor');
export const UNYT_HAPP = path.join(VENDOR_DIR, 'unyt.happ');
export const UNYT_LIBRARY = path.join(VENDOR_DIR, 'smart_agreement_library', 'library');
export const HOLOHOMES_TEMPLATES = path.join(UNYT_DIR, 'templates');

export interface LoadedTemplate {
  codeTemplate: CodeTemplateInput;
  /** Live agreement files (`agreements/agreement_rules_*.json`), lowest-sorting first. */
  agreements: Omit<SmartAgreementInput, 'code_template_id'>[];
  /** Documentation-only examples (`agreements/example_agreement_rules*.json`). */
  examples: Omit<SmartAgreementInput, 'code_template_id'>[];
}

const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

export function loadTemplate(dir: string): LoadedTemplate {
  if (!existsSync(dir)) throw new Error(`no template at ${dir}; run \`npm run fetch --workspace unyt\``);
  const options = readJson(path.join(dir, 'other_options.json'));
  const codeTemplate: CodeTemplateInput = {
    title: path.basename(dir),
    execution_code: readFileSync(path.join(dir, 'execution_code.rhai'), 'utf8'),
    runtime_input_signature: readJson(path.join(dir, 'runtime_input_signature.json')),
    output_signature: readJson(path.join(dir, 'output_signature.json')),
    agreement_definition_input: readJson(path.join(dir, 'agreement_definition_input.json')),
    one_time_run: Boolean(options.one_time_run),
    aggregate_execution: Boolean(options.aggregate_execution),
    tags: options.tags ?? [],
    permissions: options.permissions ?? { Default: null },
  };
  const agreementsDir = path.join(dir, 'agreements');
  const files = existsSync(agreementsDir) ? readdirSync(agreementsDir).sort() : [];
  const parse = (file: string) => {
    const json = readJson(path.join(agreementsDir, file));
    return {
      title: json.title,
      input_rules: json.input_rules,
      roles: json.roles,
      executor_rules: json.executor_rules,
      tags: json.tags ?? [],
      permissions: json.permissions ?? { Default: null },
    };
  };
  return {
    codeTemplate,
    agreements: files.filter(f => f.startsWith('agreement_rules_') && f.endsWith('.json')).map(parse),
    examples: files.filter(f => f.startsWith('example_agreement_rules') && f.endsWith('.json')).map(parse),
  };
}

export const libraryTemplate = (title: string) => loadTemplate(path.join(UNYT_LIBRARY, title));
export const holohomesTemplate = (title: string) => loadTemplate(path.join(HOLOHOMES_TEMPLATES, title));
