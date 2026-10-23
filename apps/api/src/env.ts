import type { Tier } from '@zeno/core';

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  AI: Ai;
  SCAN_BURST: RateLimiter;
  API_BURST: RateLimiter;
  SENSITIVE_BURST: RateLimiter;

  ENVIRONMENT: 'production' | 'staging' | 'development';
  SUPABASE_URL: string;
  SUPABASE_PUBLISHABLE_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  /** Only for projects still on the legacy shared JWT secret. New projects verify with JWKS. */
  SUPABASE_JWT_SECRET?: string;

  APP_ORIGIN: string;
  SITE_ORIGIN: string;
  ADMIN_ORIGIN: string;
  EMAIL_FROM: string;

  OCR_MODEL: string;
  OCR_STRUCTURE_MODEL: string;

  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_PRICE_MONTHLY: string;
  STRIPE_PRICE_YEARLY: string;

  RESEND_API_KEY: string;
  TURNSTILE_SECRET_KEY: string;
  IP_HASH_SECRET: string;
}

export interface AuthUser {
  id: string;
  email: string | null;
  aal: 'aal1' | 'aal2';
  isAnonymous: boolean;
  /** Raw access token, used to make RLS-enforced calls on the user's behalf. */
  token: string;
}

export interface Variables {
  requestId: string;
  ipHash: string;
  user: AuthUser;
  tier: Tier;
  adminRole: 'owner' | 'support' | 'compliance' | 'viewer';
}

export type AppEnv = { Bindings: Env; Variables: Variables };
