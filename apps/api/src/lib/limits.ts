import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv, RateLimiter } from '../env';
import { tooMany } from './http';

/** Burst limiting with the Workers Rate Limiting binding, keyed by user id or hashed IP. */
export function burst(
  binding: keyof Pick<AppEnv['Bindings'], 'SCAN_BURST' | 'API_BURST' | 'SENSITIVE_BURST'>,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const limiter = c.env[binding] as RateLimiter | undefined;
    if (limiter) {
      const key = `${binding}:${c.get('user')?.id ?? c.get('ipHash')}`;
      const { success } = await limiter.limit({ key });
      if (!success) throw tooMany('slow_down');
    }
    await next();
  };
}

export function clientIp(c: Context): string | null {
  return c.req.header('CF-Connecting-IP') ?? null;
}
