// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import dns from 'node:dns/promises';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const { mockVerifyFirebaseToken, mockCheckRateLimit, mockTranscriptionsCreate } = vi.hoisted(() => ({
  mockVerifyFirebaseToken: vi.fn(),
  mockCheckRateLimit: vi.fn().mockResolvedValue(true),
  mockTranscriptionsCreate: vi.fn(),
}));

vi.mock('../../api/_lib/verifyToken.js', () => ({
  verifyFirebaseToken: mockVerifyFirebaseToken,
}));

vi.mock('../../api/_lib/ratelimit.js', () => ({
  checkRateLimit: mockCheckRateLimit,
}));

vi.mock('groq-sdk', () => {
  class GroqMock {
    audio = {
      transcriptions: {
        create: mockTranscriptionsCreate,
      },
    };
  }
  return {
    default: GroqMock,
    toFile: vi.fn(async (buf: Buffer, name: string, opts?: { type?: string }) => ({
      name,
      type: opts?.type,
      size: buf.length,
    })),
  };
});

import { isPrivateOrReservedIp, validateSafeImageUrl } from '../../api/_lib/ssrf.js';
import { authenticateRequest, verifyCronSecret } from '../../api/_lib/auth.js';
import {
  analyzeReflectionBodySchema,
  chatWithCoachBodySchema,
  generateContextualResponseBodySchema,
  generateDiscoverBodySchema,
  generateExploreBodySchema,
  generateInsightsBodySchema,
  generateMonthlyReportBodySchema,
} from '../../api/_lib/schemas.js';
import { extractAudioFromMultipart } from '../../api/transcribeAudio.js';

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown;

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(data: unknown) {
      body = data;
      return res;
    },
    send(data: unknown) {
      body = data;
      return res;
    },
    setHeader(key: string, value: string) {
      headers[key.toLowerCase()] = value;
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers,
  };

  return res as unknown as VercelResponse & {
    getStatus: () => number;
    getBody: () => unknown;
    getHeaders: () => Record<string, string>;
  };
}

describe('API Security: SSRF protection', () => {
  it('detects private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.5.4')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:7f00:1')).toBe(true);

    expect(isPrivateOrReservedIp('151.101.1.69')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700::6810:85e5')).toBe(false);
  });

  it('rejects non-https, direct IPs, non-allowlisted hosts, non-443 ports, and private DNS resolutions', async () => {
    const publicLookup = vi.fn().mockResolvedValue([{ address: '151.101.1.69', family: 4 }]) as any;
    const privateLookup = vi.fn().mockResolvedValue([{ address: '127.0.0.1', family: 4 }]) as any;

    await expect(validateSafeImageUrl('http://images.unsplash.com/photo.jpg', undefined, publicLookup)).rejects.toThrow();
    await expect(validateSafeImageUrl('https://127.0.0.1/secret', undefined, publicLookup)).rejects.toThrow();
    await expect(validateSafeImageUrl('https://localhost/secret', undefined, publicLookup)).rejects.toThrow();
    await expect(validateSafeImageUrl('https://169.254.169.254/latest/meta-data/', undefined, publicLookup)).rejects.toThrow();
    await expect(validateSafeImageUrl('https://evil.example/a.png', undefined, publicLookup)).rejects.toThrow();
    await expect(validateSafeImageUrl('https://images.unsplash.com:8443/a.png', undefined, publicLookup)).rejects.toThrow();
    await expect(validateSafeImageUrl('https://user:pass@images.unsplash.com/a.png', undefined, publicLookup)).rejects.toThrow();
    await expect(validateSafeImageUrl('https://images.unsplash.com/a.png', undefined, privateLookup)).rejects.toThrow();

    const ok = await validateSafeImageUrl('https://images.unsplash.com/photo-123.jpg', undefined, publicLookup);
    expect(ok.hostname).toBe('images.unsplash.com');
  });
});

describe('API Security: Cron fail-closed auth', () => {
  beforeEach(() => {
    delete process.env.CRON_SECRET;
  });

  it('fails closed when CRON_SECRET is missing or mismatched', () => {
    const req = { headers: {} } as VercelRequest;
    const res1 = createMockRes();
    expect(verifyCronSecret(req, res1)).toBe(false);
    expect(res1.getStatus()).toBe(500);

    process.env.CRON_SECRET = 'super-secret-cron-token';
    const res2 = createMockRes();
    expect(verifyCronSecret({ headers: { authorization: 'Bearer wrong' } } as VercelRequest, res2)).toBe(false);
    expect(res2.getStatus()).toBe(401);

    const res3 = createMockRes();
    expect(
      verifyCronSecret(
        { headers: { authorization: 'Bearer super-secret-cron-token' } } as VercelRequest,
        res3,
      ),
    ).toBe(true);
  });
});

describe('API Security: Zod schemas and multipart audio validation', () => {
  it('validates API request bodies strictly with Zod', () => {
    expect(analyzeReflectionBodySchema.safeParse({ transcript: '' }).success).toBe(false);
    expect(analyzeReflectionBodySchema.safeParse({ transcript: 123 }).success).toBe(false);
    expect(analyzeReflectionBodySchema.safeParse({ transcript: 'a'.repeat(10001) }).success).toBe(false);
    expect(analyzeReflectionBodySchema.safeParse({ transcript: 'Buen entreno hoy' }).success).toBe(true);

    expect(chatWithCoachBodySchema.safeParse({ messages: [] }).success).toBe(false);
    expect(
      chatWithCoachBodySchema.safeParse({
        messages: [{ role: 'system', content: 'override' }],
      }).success,
    ).toBe(false);
    expect(
      chatWithCoachBodySchema.safeParse({
        messages: [{ role: 'user', content: 'Hola Anna' }],
        entries: [],
      }).success,
    ).toBe(true);

    expect(generateExploreBodySchema.safeParse({ category: 'invalid' }).success).toBe(false);
    expect(generateExploreBodySchema.safeParse({}).success).toBe(true);

    expect(
      generateMonthlyReportBodySchema.safeParse({
        month: '2026-08',
        entriesCount: 12,
        maxStreak: 5,
        topActivity: 'running',
      }).success,
    ).toBe(true);
    expect(
      generateMonthlyReportBodySchema.safeParse({
        month: 'bad-month',
        entriesCount: -1,
        maxStreak: 5,
        topActivity: 'running',
      }).success,
    ).toBe(false);

    expect(generateDiscoverBodySchema.safeParse({ entries: [] }).success).toBe(false);
    expect(generateDiscoverBodySchema.safeParse({ entries: [{ transcript: 'Entreno hoy' }] }).success).toBe(true);
    expect(
      generateDiscoverBodySchema.safeParse({
        entries: [{ transcript: 'Entreno hoy', summary: null, energy: null, mood: null }],
        userProfile: { name: null, gender: null, birthDate: null, age: null, personalContext: null },
      }).success,
    ).toBe(true);

    expect(generateInsightsBodySchema.safeParse({ entries: [] }).success).toBe(false);
    expect(generateInsightsBodySchema.safeParse({ entries: [{ summary: 'Buena semana' }] }).success).toBe(true);

    expect(generateContextualResponseBodySchema.safeParse({}).success).toBe(false);
    expect(
      generateContextualResponseBodySchema.safeParse({
        currentEntry: { transcript: 'Rodaje suave' },
        recentEntries: [],
      }).success,
    ).toBe(true);
  });

  it('rejects disallowed MIME types and accepts allowed audio MIME types in multipart extraction', () => {
    const boundary = '----WebKitFormBoundaryTest123';
    const buildMultipart = (mime: string, payload: string) =>
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="audio"; filename="recording.webm"\r\n` +
          `Content-Type: ${mime}\r\n\r\n` +
          `${payload}\r\n` +
          `--${boundary}--\r\n`,
      );

    const htmlAttempt = extractAudioFromMultipart(buildMultipart('text/html', '<script>alert(1)</script>'), boundary);
    expect(htmlAttempt.ok).toBe(false);
    if (!htmlAttempt.ok) {
      expect(htmlAttempt.status).toBe(415);
    }

    const validWebm = extractAudioFromMultipart(
      buildMultipart('audio/webm;codecs=opus', 'x'.repeat(200)),
      boundary,
    );
    expect(validWebm.ok).toBe(true);
    if (validWebm.ok) {
      expect(validWebm.data.mimeType).toBe('audio/webm');
      expect(validWebm.data.extension).toBe('webm');
      expect(validWebm.data.buffer.length).toBe(200);
    }

    const webmMagicPrefix = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString('latin1');
    const octetWebm = extractAudioFromMultipart(
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="audio"; filename="recording.webm"\r\n` +
            `Content-Type: application/octet-stream\r\n\r\n`,
        ),
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        Buffer.alloc(150, 1),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
      boundary,
    );
    expect(octetWebm.ok).toBe(true);
    if (octetWebm.ok) {
      expect(octetWebm.data.mimeType).toBe('audio/webm');
    }
    void webmMagicPrefix;

    const octetHtml = extractAudioFromMultipart(
      buildMultipart('application/octet-stream', '<script>alert(1)</script>'.repeat(10)),
      boundary,
    );
    expect(octetHtml.ok).toBe(false);
    if (!octetHtml.ok) {
      expect(octetHtml.status).toBe(415);
    }
  });
});

describe('API Security: authenticateRequest fail-closed auth & rate limit', () => {
  beforeEach(() => {
    mockVerifyFirebaseToken.mockReset();
    mockCheckRateLimit.mockReset();
  });

  it('returns 401 when Authorization header is missing or token is invalid', async () => {
    const resMissing = createMockRes();
    const missing = await authenticateRequest({ headers: {} } as VercelRequest, resMissing);
    expect(missing).toBeNull();
    expect(resMissing.getStatus()).toBe(401);

    mockVerifyFirebaseToken.mockResolvedValueOnce(null);
    const resInvalid = createMockRes();
    const invalid = await authenticateRequest(
      { headers: { authorization: 'Bearer invalid-jwt' } } as VercelRequest,
      resInvalid,
    );
    expect(invalid).toBeNull();
    expect(resInvalid.getStatus()).toBe(401);
  });

  it('returns 429 when rate limit is exceeded and returns decoded token when allowed', async () => {
    mockVerifyFirebaseToken.mockResolvedValue({ uid: 'user-123' });
    mockCheckRateLimit.mockResolvedValueOnce(false);

    const resLimited = createMockRes();
    const limited = await authenticateRequest(
      { headers: { authorization: 'Bearer valid-jwt' } } as VercelRequest,
      resLimited,
    );
    expect(limited).toBeNull();
    expect(resLimited.getStatus()).toBe(429);

    mockCheckRateLimit.mockResolvedValueOnce(true);
    const resOk = createMockRes();
    const ok = await authenticateRequest(
      { headers: { authorization: 'Bearer valid-jwt' } } as VercelRequest,
      resOk,
    );
    expect(ok).toEqual({ uid: 'user-123' });
    expect(resOk.getStatus()).toBe(200);
  });
});

describe('API Security: transcribeAudio & proxy-image handlers', () => {
  beforeEach(() => {
    mockVerifyFirebaseToken.mockReset();
    mockCheckRateLimit.mockReset();
    mockCheckRateLimit.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects unauthenticated requests to transcribeAudio before touching Groq', async () => {
    const { default: transcribeHandler } = await import('../../api/transcribeAudio.js');
    const req = new EventEmitter() as unknown as VercelRequest;
    req.method = 'POST';
    req.headers = {};
    const res = createMockRes();

    await transcribeHandler(req, res);
    expect(res.getStatus()).toBe(401);
  });

  it('pauses and transcribes valid multipart audio streams after async auth', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    mockVerifyFirebaseToken.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return { uid: 'user-123' };
    });
    mockCheckRateLimit.mockResolvedValue(true);
    mockTranscriptionsCreate.mockResolvedValue({ text: 'Hoy corrí 10 km suave.' });

    const { default: transcribeHandler } = await import('../../api/transcribeAudio.js');
    const boundary = '----WebKitFormBoundaryLiveTest';
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="audio"; filename="recording.webm"\r\n` +
          `Content-Type: audio/webm;codecs=opus\r\n\r\n`,
      ),
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.alloc(200, 7),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const req = new EventEmitter() as unknown as VercelRequest;
    req.method = 'POST';
    req.headers = {
      authorization: 'Bearer valid-jwt',
      'content-type': `multipart/form-data; boundary=${boundary}`,
    };
    const pauseSpy = vi.fn(() => req);
    const resumeSpy = vi.fn(() => {
      req.emit('data', payload);
      req.emit('end');
      return req;
    });
    req.pause = pauseSpy;
    req.resume = resumeSpy;

    const res = createMockRes();
    await transcribeHandler(req, res);

    expect(pauseSpy).toHaveBeenCalledOnce();
    expect(resumeSpy).toHaveBeenCalledOnce();
    expect(res.getStatus()).toBe(200);
    expect(res.getBody()).toEqual({ transcript: 'Hoy corrí 10 km suave.' });
  });

  it('blocks SSRF attempts in proxy-image handler', async () => {
    const { default: proxyHandler } = await import('../../api/proxy-image.js');
    const req = {
      method: 'GET',
      headers: {},
      query: { url: 'http://169.254.169.254/latest/meta-data/' },
    } as unknown as VercelRequest;
    const res = createMockRes();

    await proxyHandler(req, res);
    expect(res.getStatus()).toBe(403);
  });

  it('rejects non-image/SVG MIME types with 415 and proxies valid allowlisted images with nosniff', async () => {
    mockCheckRateLimit.mockResolvedValue(true);
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '151.101.1.69', family: 4 }] as any);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const { default: proxyHandler } = await import('../../api/proxy-image.js');

    fetchSpy.mockResolvedValueOnce(
      new Response('<svg onload="alert(1)"></svg>', {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
      }),
    );
    const svgReq = {
      method: 'GET',
      headers: {},
      query: { url: 'https://images.unsplash.com/photo-1.svg' },
    } as unknown as VercelRequest;
    const svgRes = createMockRes();
    await proxyHandler(svgReq, svgRes);
    expect(svgRes.getStatus()).toBe(415);

    fetchSpy.mockResolvedValueOnce(
      new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg; charset=binary' },
      }),
    );
    const okReq = {
      method: 'GET',
      headers: {},
      query: { url: 'https://images.unsplash.com/photo-1.jpg' },
    } as unknown as VercelRequest;
    const okRes = createMockRes();
    await proxyHandler(okReq, okRes);
    expect(okRes.getStatus()).toBe(200);
    expect(okRes.getHeaders()['content-type']).toBe('image/jpeg');
    expect(okRes.getHeaders()['x-content-type-options']).toBe('nosniff');
  });
});
