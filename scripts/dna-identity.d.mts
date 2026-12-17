// Types for scripts/dna-identity.mjs.
export declare const CANONICAL_IDENTITY_FILE: string;
export declare function identityFile(): string;
export declare function isExperimental(file?: string): boolean;
export declare function readIdentity(file?: string): Record<string, unknown>;
export declare function identityLabel(file?: string): string;
