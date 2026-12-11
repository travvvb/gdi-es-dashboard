/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional absolute API origin for local dev, e.g. http://localhost:3001 */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
