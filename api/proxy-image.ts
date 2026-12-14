import type { VercelRequest, VercelResponse } from '@vercel/node';
import { z } from 'zod';
import { getClientIp } from './_lib/auth.js';
import { checkRateLimit } from './_lib/ratelimit.js';
import { ALLOWED_IMAGE_MIME_TYPES, validateSafeImageUrl } from './_lib/ssrf.js';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 2;

const querySchema = z.object({
  url: z.string().trim().min(1, 'Missing url parameter').max(2048, 'URL too long'),
});

async function fetchValidatedImage(initialUrl: string): Promise<Response> {
  let currentUrl = await validateSafeImageUrl(initialUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Trainlog Proxy',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error('Blocked unsafe or excessive redirect');
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = await validateSafeImageUrl(nextUrl);
      continue;
    }

    return res;
  }

  throw new Error('Blocked excessive redirects');
}

async function readLimitedBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
  }

  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    return Buffer.from(ab);
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('PAYLOAD_TOO_LARGE');
      }
      chunks.push(Buffer.from(value));
    }
  }

  return Buffer.concat(chunks, totalBytes);
}

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  if (request.method !== 'GET') {
    return response.status(405).json({ error: 'Method not allowed.' });
  }

  const isAllowed = await checkRateLimit(getClientIp(request), {
    prefix: 'proxy_img',
    limit: 60,
    window: '1 m',
  });
  if (!isAllowed) {
    return response.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  const rawUrl = Array.isArray(request.query.url) ? request.query.url[0] : request.query.url;
  const parsedQuery = querySchema.safeParse({ url: rawUrl });

  if (!parsedQuery.success) {
    return response.status(400).json({ error: 'Missing or invalid url parameter' });
  }

  try {
    const fetchResponse = await fetchValidatedImage(parsedQuery.data.url);

    if (!fetchResponse.ok) {
      return response.status(fetchResponse.status).json({ error: 'Failed to fetch image' });
    }

    const rawContentType = fetchResponse.headers.get('content-type') ?? '';
    const mimeType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';

    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      return response.status(415).json({ error: 'Unsupported media type' });
    }

    const buffer = await readLimitedBuffer(fetchResponse, MAX_IMAGE_BYTES);

    response.setHeader('Content-Type', mimeType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    return response.status(200).send(buffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';

    if (message === 'PAYLOAD_TOO_LARGE') {
      return response.status(413).json({ error: 'Image exceeds maximum allowed size' });
    }

    if (
      message.includes('allowlist') ||
      message.includes('HTTPS') ||
      message.includes('IP') ||
      message.includes('port') ||
      message.includes('Invalid URL') ||
      message.includes('credentials') ||
      message.includes('redirect') ||
      message.includes('DNS')
    ) {
      return response.status(403).json({ error: 'Image URL is not permitted' });
    }

    return response.status(502).json({ error: 'Failed to proxy image' });
  }
}
