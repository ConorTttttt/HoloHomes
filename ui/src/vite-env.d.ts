/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FLOWSTA_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __HH_EXPECTED_DNA_IDENTITY__: {
  dnaHash: string;
  dnaVersion: string;
  experimental: boolean;
  sourceLabel: string;
} | undefined;
