import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGetIdToken } = vi.hoisted(() => ({
  mockGetIdToken: vi.fn(),
}));

vi.mock('@/lib/firebase', () => ({
  auth: {
    currentUser: {
      getIdToken: mockGetIdToken,
    },
  },
}));

import { transcribeAudio, ApiError } from '@/lib/api';

describe('API Client: transcribeAudio', () => {
  beforeEach(() => {
    mockGetIdToken.mockResolvedValue('firebase-jwt-token');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends multipart FormData with matching filename extension and Bearer auth header', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ transcript: 'Sesión completada' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const mp4Blob = new Blob(['mp4-bytes'], { type: 'audio/mp4' });
    const result = await transcribeAudio(mp4Blob);

    expect(result).toBe('Sesión completada');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('/api/transcribeAudio');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ Authorization: 'Bearer firebase-jwt-token' });

    const body = init?.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    const uploaded = body.get('audio') as File;
    expect(uploaded.name).toBe('recording.mp4');
  });

  it('throws ApiError with 422 when returned transcript is empty and propagates HTTP errors', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ transcript: '   ' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(transcribeAudio(new Blob(['a'], { type: 'audio/webm' }))).rejects.toMatchObject({
      name: 'ApiError',
      statusCode: 422,
    });

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Unsupported audio format.' }), {
        status: 415,
      }),
    );
    await expect(transcribeAudio(new Blob(['a'], { type: 'audio/webm' }))).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});
