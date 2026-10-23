/// <reference types="astro/client" />
interface ImportMetaEnv {
  readonly PUBLIC_PLUS_MONTHLY?: string;
  readonly PUBLIC_PLUS_YEARLY?: string;
  readonly PUBLIC_CONTACT_EMAIL?: string;
  readonly PUBLIC_API_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
