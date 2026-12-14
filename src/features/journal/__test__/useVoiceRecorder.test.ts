import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useVoiceRecorder } from '@/features/journal/useVoiceRecorder';

describe('Hook: useVoiceRecorder', () => {
  const stopTrack = vi.fn();
  const mockStream = {
    getTracks: () => [{ stop: stopTrack }],
  } as unknown as MediaStream;

  beforeEach(() => {
    stopTrack.mockReset();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records audio and produces a Blob with the supported MIME type', async () => {
    let instance!: MockMediaRecorder;
    class MockMediaRecorder {
      static isTypeSupported = vi.fn((mime: string) => mime === 'audio/mp4');
      state: 'inactive' | 'recording' = 'inactive';
      mimeType: string;
      stream: MediaStream;
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(stream: MediaStream, opts?: { mimeType?: string }) {
        this.stream = stream;
        this.mimeType = opts?.mimeType ?? '';
        instance = this;
      }
      start = vi.fn(() => {
        this.state = 'recording';
      });
      stop = vi.fn(() => {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['audio-chunk'], { type: 'audio/mp4' }) });
        this.onstop?.();
      });
    }

    vi.stubGlobal('MediaRecorder', MockMediaRecorder);

    const { result } = renderHook(() => useVoiceRecorder());

    await act(async () => {
      await result.current.startRecording();
    });

    expect(result.current.status).toBe('recording');
    expect(instance.mimeType).toBe('audio/mp4');

    act(() => {
      result.current.stopRecording();
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.audioBlob).not.toBeNull();
    expect(result.current.audioBlob?.type).toBe('audio/mp4');
    expect(stopTrack).toHaveBeenCalled();
  });

  it('falls back to default MediaRecorder options when no candidate MIME type is reported supported', async () => {
    const constructorSpy = vi.fn();
    class FallbackMediaRecorder {
      static isTypeSupported = vi.fn(() => false);
      state: 'inactive' | 'recording' = 'inactive';
      mimeType = '';
      stream: MediaStream;
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;

      constructor(stream: MediaStream, opts?: { mimeType?: string }) {
        constructorSpy(opts);
        this.stream = stream;
      }
      start = vi.fn(() => {
        this.state = 'recording';
      });
      stop = vi.fn(() => {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['chunk'], { type: 'audio/webm' }) });
        this.onstop?.();
      });
    }

    vi.stubGlobal('MediaRecorder', FallbackMediaRecorder);

    const { result } = renderHook(() => useVoiceRecorder());

    await act(async () => {
      await result.current.startRecording();
    });

    expect(constructorSpy).toHaveBeenCalledWith(undefined);
    act(() => {
      result.current.stopRecording();
    });
    expect(result.current.audioBlob?.type).toBe('audio/webm');
  });
});
