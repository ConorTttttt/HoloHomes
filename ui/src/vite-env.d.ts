/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FLOWSTA_CLIENT_ID?: string;
  readonly VITE_SIMULATED_VAULT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
