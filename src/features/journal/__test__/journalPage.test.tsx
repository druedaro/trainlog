import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@/test-utils';
import { BrowserRouter } from 'react-router';
import { JournalPage } from '@/features/journal/JournalPage';
import { useAuth } from '@/features/auth/useAuth';
import { useVoiceRecorder } from '@/features/journal/useVoiceRecorder';
import { transcribeAudio, ApiError } from '@/lib/api';

vi.mock('@/features/auth/useAuth', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/features/journal/useVoiceRecorder', () => ({
  useVoiceRecorder: vi.fn(),
}));

vi.mock('@/features/journal/CalendarView', () => ({
  CalendarView: () => <div data-testid="calendar-view">Calendar</div>,
}));

vi.mock('@/features/journal/RecentEntries', () => ({
  RecentEntries: () => <div data-testid="recent-entries">Recent</div>,
}));

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    transcribeAudio: vi.fn(),
  };
});

describe('Feature: Journal Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useAuth).mockReturnValue({ user: { uid: '123' } } as any);
  });

  it('Given the user is authenticated and idle, When rendering, Then it shows the record button and calendar', () => {
    vi.mocked(useVoiceRecorder).mockReturnValue({
      status: 'idle',
      durationMs: 0,
      audioBlob: null,
      errorMessage: null,
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      resetRecording: vi.fn(),
    } as any);

    render(
      <BrowserRouter>
        <JournalPage />
      </BrowserRouter>
    );

    expect(screen.getByText('Tips para grabar')).toBeInTheDocument();
    expect(screen.getByTestId('calendar-view')).toBeInTheDocument();
  });

  it('Given a recorded audio blob, When clicking Transcribir, Then it shows loading state and opens TranscriptEditor with the transcript', async () => {
    const audioBlob = new Blob(['fake-audio-data'], { type: 'audio/webm' });
    let resolveTranscription!: (value: string) => void;
    vi.mocked(transcribeAudio).mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveTranscription = resolve;
        }),
    );

    vi.mocked(useVoiceRecorder).mockReturnValue({
      status: 'idle',
      durationMs: 4200,
      audioBlob,
      errorMessage: null,
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      resetRecording: vi.fn(),
    } as any);

    render(
      <BrowserRouter>
        <JournalPage />
      </BrowserRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Transcribir' }));

    expect(transcribeAudio).toHaveBeenCalledWith(audioBlob);
    expect(screen.getByText('Transcribiendo tu grabación…')).toBeInTheDocument();

    resolveTranscription('Hoy hice series de fuerza en sentadilla.');

    await waitFor(() => {
      expect(screen.getByDisplayValue('Hoy hice series de fuerza en sentadilla.')).toBeInTheDocument();
    });
  });

  it('Given a recorded audio blob, When transcribeAudio rejects with ApiError, Then it displays the error and allows retrying', async () => {
    const audioBlob = new Blob(['fake-audio-data'], { type: 'audio/webm' });
    vi.mocked(transcribeAudio).mockRejectedValueOnce(
      new ApiError('Transcription failed: {"error":"Unsupported audio format"}', 415),
    );

    vi.mocked(useVoiceRecorder).mockReturnValue({
      status: 'idle',
      durationMs: 3000,
      audioBlob,
      errorMessage: null,
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      resetRecording: vi.fn(),
    } as any);

    render(
      <BrowserRouter>
        <JournalPage />
      </BrowserRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Transcribir' }));

    await waitFor(() => {
      expect(
        screen.getByText('Transcription failed: {"error":"Unsupported audio format"}'),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Transcribir' })).toBeInTheDocument();
  });
});
