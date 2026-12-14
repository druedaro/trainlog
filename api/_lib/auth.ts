import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { verifyFirebaseToken } from './verifyToken.js';
import { checkRateLimit, type RateLimitOptions } from './ratelimit.js';

export function extractBearerToken(authHeader?: string): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^\s*Bearer\s+(\S+)\s*$/i);
  return match?.[1] ?? null;
}

/**
 * Verifies the Firebase ID token from Authorization header and checks Upstash rate limit
 * before allowing any endpoint to consume Groq quota or access data.
 * Sends the HTTP error response and returns null on failure.
 */
export async function authenticateRequest(
  request: VercelRequest,
  response: VercelResponse,
  rateLimitOptions?: RateLimitOptions,
): Promise<DecodedIdToken | null> {
  const token = extractBearerToken(request.headers.authorization);
  if (!token) {
    response.status(401).json({ error: 'Authentication required.' });
    return null;
  }

  const decodedToken = await verifyFirebaseToken(token);
  if (!decodedToken) {
    response.status(401).json({ error: 'Unauthorized' });
    return null;
  }

  const isAllowed = await checkRateLimit(decodedToken.uid, rateLimitOptions);
  if (!isAllowed) {
    response.status(429).json({ error: 'Too many requests. Please try again later.' });
    return null;
  }

  return decodedToken;
}

/**
 * Verifies Vercel Cron requests fail-closed using timing-safe comparison against CRON_SECRET.
 */
export function verifyCronSecret(
  request: VercelRequest,
  response: VercelResponse,
): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    response.status(500).json({ error: 'Cron secret is not configured.' });
    return false;
  }

  const provided = request.headers.authorization ?? '';
  const expected = `Bearer ${secret}`;

  const providedBuf = Buffer.from(provided, 'utf-8');
  const expectedBuf = Buffer.from(expected, 'utf-8');

  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    response.status(401).json({ error: 'Unauthorized' });
    return false;
  }

  return true;
}

export function getClientIp(request: VercelRequest): string {
  const forwarded = request.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0]!.trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(',')[0]!.trim();
  }
  const realIp = request.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return request.socket?.remoteAddress || 'unknown';
}
