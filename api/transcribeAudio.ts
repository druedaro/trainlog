import type { VercelRequest, VercelResponse } from '@vercel/node';
import Groq from 'groq-sdk';
import { z } from 'zod';
import { authenticateRequest } from './_lib/auth.js';

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_MULTIPART_BYTES = MAX_AUDIO_BYTES + 64 * 1024;
const MIN_AUDIO_BYTES = 100;

const ALLOWED_AUDIO_MIME_TO_EXT = {
  'audio/webm': 'webm',
  'video/webm': 'webm',
  'audio/x-matroska': 'webm',
  'audio/mp4': 'mp4',
  'video/mp4': 'mp4',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'm4a',
  'audio/x-aac': 'm4a',
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mpga': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
} as const;

type AllowedAudioMime = keyof typeof ALLOWED_AUDIO_MIME_TO_EXT;

const allowedMimeSchema = z.enum(
  Object.keys(ALLOWED_AUDIO_MIME_TO_EXT) as [AllowedAudioMime, ...AllowedAudioMime[]],
);

const boundarySchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9'()+_,\-./:=? ]+$/, 'Invalid multipart boundary.');

interface ExtractedAudioPart {
  buffer: Buffer;
  mimeType: AllowedAudioMime;
  extension: string;
}

function detectAudioMimeFromBytes(buf: Buffer): AllowedAudioMime | null {
  if (buf.length < 4) return null;
  // WebM / Matroska EBML header
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'audio/webm';
  }
  // Ogg container
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return 'audio/ogg';
  }
  // WAV / RIFF
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    return 'audio/wav';
  }
  // FLAC
  if (buf.subarray(0, 4).toString('ascii') === 'fLaC') {
    return 'audio/flac';
  }
  // MP4 / M4A ftyp box at offset 4
  if (buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'audio/mp4';
  }
  // MP3 ID3 tag or MPEG frame sync
  if (
    buf.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0)
  ) {
    return 'audio/mpeg';
  }
  return null;
}

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  if (request.method !== 'POST') {
    return response.status(405).json({ error: 'Method not allowed.' });
  }

  // Pause stream synchronously before async auth/rate-limit calls so chunks aren't missed
  if (typeof request.pause === 'function') {
    request.pause();
  }

  const decodedToken = await authenticateRequest(request, response, {
    prefix: 'transcribe',
    limit: 15,
    window: '1 m',
  });
  if (!decodedToken) return;

  const groqApiKey = process.env.GROQ_API_KEY;
  if (!groqApiKey) {
    return response.status(500).json({ error: 'Transcription service is not configured.' });
  }

  const contentLengthHeader = request.headers['content-length'];
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_BYTES) {
      return response.status(413).json({ error: 'Audio file exceeds maximum allowed size (10 MB).' });
    }
  }

  try {
    const contentType = request.headers['content-type'] ?? '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      return response.status(400).json({ error: 'Expected multipart/form-data with an audio file.' });
    }

    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
    const rawBoundary = boundaryMatch?.[1] ?? boundaryMatch?.[2] ?? '';
    const parsedBoundary = boundarySchema.safeParse(rawBoundary);

    if (!parsedBoundary.success) {
      return response.status(400).json({ error: 'Invalid multipart boundary.' });
    }

    let body: Buffer;
    if (Buffer.isBuffer(request.body)) {
      body = request.body;
    } else if (typeof request.body === 'string' && request.body.length > 0) {
      body = Buffer.from(request.body, 'latin1');
    } else if ((request as { readableEnded?: boolean }).readableEnded) {
      return response.status(400).json({ error: 'No audio data received.' });
    } else {
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      await new Promise<void>((resolve, reject) => {
        let rejected = false;
        request.on('data', (chunk: Buffer | Uint8Array | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > MAX_MULTIPART_BYTES) {
            if (!rejected) {
              rejected = true;
              reject(new Error('PAYLOAD_TOO_LARGE'));
              if (typeof request.destroy === 'function') {
                request.destroy();
              }
            }
            return;
          }
          chunks.push(buf);
        });
        request.on('end', () => {
          if (!rejected) resolve();
        });
        request.on('error', (err) => {
          if (!rejected) reject(err);
        });
        if (typeof request.resume === 'function') {
          request.resume();
        }
      });

      body = Buffer.concat(chunks, totalBytes);
    }

    if (body.length > MAX_MULTIPART_BYTES) {
      return response.status(413).json({ error: 'Audio file exceeds maximum allowed size (10 MB).' });
    }

    if (body.length === 0) {
      return response.status(400).json({ error: 'No audio data received.' });
    }

    const extracted = extractAudioFromMultipart(body, parsedBoundary.data);
    if ('error' in extracted) {
      return response.status(extracted.status).json({ error: extracted.error });
    }

    const { buffer: audioBuffer, mimeType, extension } = extracted.data;

    if (audioBuffer.length < MIN_AUDIO_BYTES) {
      return response.status(400).json({ error: 'Audio file is too small or empty.' });
    }

    if (audioBuffer.length > MAX_AUDIO_BYTES) {
      return response.status(413).json({ error: 'Audio file exceeds maximum allowed size (10 MB).' });
    }

    const groq = new Groq({ apiKey: groqApiKey });
    const { toFile } = await import('groq-sdk');
    const audioFile = await toFile(audioBuffer, `recording.${extension}`, { type: mimeType });

    const transcription = await groq.audio.transcriptions.create({
      file: audioFile,
      model: 'whisper-large-v3-turbo',
      language: 'es',
      prompt:
        'El usuario está grabando un diario de entrenamiento en español. Habla sobre deporte, gimnasio, pesas, ejercicios, repeticiones, series, nutrición, calorías, peso corporal, descanso, sueño y recuperación física.',
    });

    const transcript = (transcription.text ?? '').trim();
    if (transcript.length === 0) {
      return response
        .status(422)
        .json({ error: 'The recording could not be transcribed. It may be too short or unclear.' });
    }

    return response.status(200).json({ transcript });
  } catch (error) {
    if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
      return response.status(413).json({ error: 'Audio file exceeds maximum allowed size (10 MB).' });
    }
    console.error('transcribeAudio failed:', error instanceof Error ? error.message : 'unknown');
    return response.status(500).json({ error: 'Transcription failed. Please try again.' });
  }
}

export function extractAudioFromMultipart(
  body: Buffer,
  boundary: string,
):
  | { ok: true; data: ExtractedAudioPart }
  | { ok: false; status: number; error: string } {
  const boundaryBuffer = Buffer.from(`--${boundary}`);
  let startIndex = body.indexOf(boundaryBuffer);
  if (startIndex === -1) {
    return { ok: false, status: 400, error: 'No audio file found in the request.' };
  }

  while (startIndex !== -1) {
    const endBoundaryIndex = body.indexOf(boundaryBuffer, startIndex + boundaryBuffer.length);
    const partEndIndex = endBoundaryIndex !== -1 ? endBoundaryIndex : body.length;
    const part = body.subarray(startIndex, partEndIndex);
    const headerEndIndex = part.indexOf(Buffer.from('\r\n\r\n'));

    if (headerEndIndex !== -1) {
      const headerStr = part.subarray(0, headerEndIndex).toString('utf-8');
      if (headerStr.includes('filename=')) {
        let fileData = part.subarray(headerEndIndex + 4);
        if (
          endBoundaryIndex !== -1 &&
          fileData.length >= 2 &&
          fileData[fileData.length - 2] === 13 &&
          fileData[fileData.length - 1] === 10
        ) {
          fileData = fileData.subarray(0, fileData.length - 2);
        }

        const contentTypeMatch = headerStr.match(/content-type:\s*([^\r\n]+)/i);
        const rawPartMime = contentTypeMatch?.[1]?.split(';')[0]?.trim().toLowerCase() ?? '';
        const validatedMime = allowedMimeSchema.safeParse(rawPartMime);

        let mimeType: AllowedAudioMime | null = validatedMime.success ? validatedMime.data : null;
        if (!mimeType && (rawPartMime === '' || rawPartMime === 'application/octet-stream')) {
          mimeType = detectAudioMimeFromBytes(fileData);
        }

        if (!mimeType) {
          return {
            ok: false,
            status: 415,
            error: 'Unsupported audio format. Allowed types: webm, mp4, m4a, ogg, mp3, wav, flac.',
          };
        }

        return {
          ok: true,
          data: {
            buffer: fileData,
            mimeType,
            extension: ALLOWED_AUDIO_MIME_TO_EXT[mimeType],
          },
        };
      }
    }

    startIndex = endBoundaryIndex;
  }

  return { ok: false, status: 400, error: 'No audio file found in the request.' };
}
