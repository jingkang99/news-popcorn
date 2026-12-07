/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** TrailBase server 地址，见 .env.example */
  readonly VITE_AUTH_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
