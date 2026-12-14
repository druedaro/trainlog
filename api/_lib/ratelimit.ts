import { Redis } from '@upstash/redis';
import { Ratelimit } from '@upstash/ratelimit';

type RateLimitWindow = Parameters<typeof Ratelimit.slidingWindow>[1];

export interface RateLimitOptions {
  prefix?: string;
  limit?: number;
  window?: RateLimitWindow;
}

let cachedRedis: Redis | null | undefined;
const limiters = new Map<string, Ratelimit>();

function getRedisClient(): Redis | null {
  if (cachedRedis !== undefined) {
    return cachedRedis;
  }

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    cachedRedis = null;
    return null;
  }

  cachedRedis = new Redis({ url, token });
  return cachedRedis;
}

function getLimiter(limit: number, window: RateLimitWindow, prefix: string): Ratelimit | null {
  const redis = getRedisClient();
  if (!redis) return null;

  const cacheKey = `${prefix}:${limit}:${window}`;
  let limiter = limiters.get(cacheKey);
  if (!limiter) {
    limiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(limit, window),
      prefix: `trainlog:${prefix}`,
      analytics: true,
    });
    limiters.set(cacheKey, limiter);
  }
  return limiter;
}

export async function checkRateLimit(
  identifier: string,
  options: RateLimitOptions = {},
): Promise<boolean> {
  const { prefix = 'ratelimit', limit = 15, window = '1 m' } = options;
  const limiter = getLimiter(limit, window, prefix);

  if (!limiter) {
    return true;
  }

  try {
    const { success } = await limiter.limit(`${prefix}_${identifier}`);
    return success;
  } catch {
    return true;
  }
}
