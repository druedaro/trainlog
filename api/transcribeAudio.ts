import type { VercelRequest, VercelResponse } from '@vercel/node';
import Groq from 'groq-sdk';
import { z } from 'zod';
import { authenticateRequest } from './_lib/auth.js';

const GROQ_API_KEY = process.env.GROQ_API_KEY;

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_MULTIPART_BYTES = MAX_AUDIO_BYTES + 64 * 1024;
const MIN_AUDIO_BYTES = 100;

const ALLOWED_AUDIO_MIME_TO_EXT = {
  'audio/webm': 'webm',
  'video/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mpga': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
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

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  if (request.method !== 'POST') {
    return response.status(405).json({ error: 'Method not allowed.' });
  }

  const decodedToken = await authenticateRequest(request, response, {
    prefix: 'transcribe',
    limit: 15,
    window: '1 m',
  });
  if (!decodedToken) return;

  if (!GROQ_API_KEY) {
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

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    await new Promise<void>((resolve, reject) => {
      let rejected = false;
      request.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_MULTIPART_BYTES) {
          if (!rejected) {
            rejected = true;
            reject(new Error('PAYLOAD_TOO_LARGE'));
            request.destroy();
          }
          return;
        }
        chunks.push(chunk);
      });
      request.on('end', () => {
        if (!rejected) resolve();
      });
      request.on('error', (err) => {
        if (!rejected) reject(err);
      });
    });

    const body = Buffer.concat(chunks, totalBytes);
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

    const groq = new Groq({ apiKey: GROQ_API_KEY });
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
        const contentTypeMatch = headerStr.match(/content-type:\s*([^\r\n]+)/i);
        const rawPartMime = contentTypeMatch?.[1]?.split(';')[0]?.trim().toLowerCase() ?? '';
        const validatedMime = allowedMimeSchema.safeParse(rawPartMime);

        if (!validatedMime.success) {
          return {
            ok: false,
            status: 415,
            error: 'Unsupported audio format. Allowed types: webm, mp4, m4a, ogg, mp3, wav, flac.',
          };
        }

        let fileData = part.subarray(headerEndIndex + 4);
        if (
          fileData.length >= 2 &&
          fileData[fileData.length - 2] === 13 &&
          fileData[fileData.length - 1] === 10
        ) {
          fileData = fileData.subarray(0, fileData.length - 2);
        }
        if (
          fileData.length >= 2 &&
          fileData[fileData.length - 2] === 45 &&
          fileData[fileData.length - 1] === 45
        ) {
          fileData = fileData.subarray(0, fileData.length - 2);
        }

        const mimeType = validatedMime.data;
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
