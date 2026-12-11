/// <reference types="vite/client" />

/** ISO timestamp injected by vite.config.ts at build time. */
declare const __BUILD_STAMP__: string;

interface ImportMetaEnv {
  /** Optional absolute API origin for local dev, e.g. http://localhost:3001 */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
