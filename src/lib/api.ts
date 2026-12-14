import { auth } from '@/lib/firebase';
import type { DiscoverDocument } from '@/types/discover';

const API_BASE_URL = '/api';

class ApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;

  if (!user) {
    throw new ApiError('You must be signed in to perform this action.', 401);
  }

  const token = await user.getIdToken();

  return {
    Authorization: `Bearer ${token}`,
  };
}

export async function transcribeAudio(audioBlob: Blob): Promise<string> {
  const headers = await getAuthHeaders();
  const formData = new FormData();
  const ext = audioBlob.type.includes('mp4')
    ? 'mp4'
    : audioBlob.type.includes('ogg')
      ? 'ogg'
      : 'webm';
  formData.append('audio', audioBlob, `recording.${ext}`);

  const response = await fetch(`${API_BASE_URL}/transcribeAudio`, {
    method: 'POST',
    headers,
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(
      `Transcription failed: ${errorText}`,
      response.status,
    );
  }

  const data = (await response.json()) as { transcript: string };

  if (!data.transcript || data.transcript.trim().length === 0) {
    throw new ApiError(
      'The recording could not be transcribed. It may have been too short or unclear.',
      422,
    );
  }

  return data.transcript;
}

export async function analyzeReflection(
  transcript: string,
): Promise<unknown> {
  const headers = await getAuthHeaders();

  const response = await fetch(`${API_BASE_URL}/analyzeReflection`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ transcript }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(
      `Analysis failed: ${errorText}`,
      response.status,
    );
  }

  return response.json();
}

export async function generateContextualResponse(
  currentEntry: unknown,
  recentEntries: unknown[],
  userProfile?: { name: string; gender: string } | null,
): Promise<{ response: string | null }> {
  const headers = await getAuthHeaders();

  const response = await fetch(`${API_BASE_URL}/generateContextualResponse`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ currentEntry, recentEntries, userProfile }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(
      `Contextual response failed: ${errorText}`,
      response.status,
    );
  }

  return response.json();
}

export async function generateDiscover(
  entries: unknown[],
  userProfile?: { name: string; gender: string } | null,
): Promise<{ articles: unknown[]; updatedAt: number }> {
  const headers = await getAuthHeaders();

  const response = await fetch(`${API_BASE_URL}/generateDiscover`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ entries, userProfile }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(
      `Discover generation failed: ${errorText}`,
      response.status,
    );
  }

  return response.json();
}

export async function generateInsights(
  entries: unknown[],
  userProfile?: { name: string; gender: string } | null,
): Promise<unknown> {
  const headers = await getAuthHeaders();

  const response = await fetch(`${API_BASE_URL}/generateInsights`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ entries, userProfile }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(
      `Insights generation failed: ${errorText}`,
      response.status,
    );
  }

  return response.json();
}

export async function sendMessageToCoach(
  messages: { role: string; content: string }[],
  entries: unknown[],
  userProfile?: { name: string; gender: string } | null,
): Promise<{ response: string }> {
  const headers = await getAuthHeaders();

  const response = await fetch(`${API_BASE_URL}/chatWithCoach`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ messages, entries, userProfile }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(
      `Chat completion failed: ${errorText}`,
      response.status,
    );
  }

  return response.json();
}

export { ApiError };

export async function generateExplore(category?: string): Promise<DiscoverDocument> {
  const headers = await getAuthHeaders();

  const response = await fetch(`${API_BASE_URL}/generateExplore`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ category }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(`Explore generation failed: ${errorText}`, response.status);
  }

  return (await response.json()) as DiscoverDocument;
}

export async function generateMonthlyReport(
  month: string, 
  entriesCount: number, 
  maxStreak: number, 
  topActivity: string, 
  userProfile?: any
): Promise<string> {
  const headers = await getAuthHeaders();

  const response = await fetch(`${API_BASE_URL}/generateMonthlyReport`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      month,
      entriesCount,
      maxStreak,
      topActivity,
      gender: userProfile?.gender,
      age: userProfile?.age
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    throw new ApiError(`Monthly report generation failed: ${errorText}`, response.status);
  }

  const data = await response.json();
  return data.summary;
}
