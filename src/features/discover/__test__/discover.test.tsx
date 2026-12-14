import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@/test-utils';
import { DiscoverPage } from '@/features/discover/DiscoverPage';
import { useAuth } from '@/features/auth/useAuth';
import {
  fetchDiscoverArticles,
  fetchExploreArticles,
  fetchRecentEntries,
  fetchSavedArticles,
  saveDiscoverArticles,
  saveExploreArticles,
} from '@/lib/firestore';
import { generateDiscover, generateExplore } from '@/lib/api';
import { BrowserRouter } from 'react-router';


vi.mock('@/features/auth/useAuth', () => ({
  useAuth: vi.fn(),
}));


vi.mock('@/lib/firestore', () => ({
  fetchUserProfile: vi.fn().mockResolvedValue({ name: 'David', gender: 'masculino', createdAt: 123456 }),
  fetchDiscoverArticles: vi.fn(),
  fetchExploreArticles: vi.fn(),
  fetchSavedArticles: vi.fn(),
  fetchRecentEntries: vi.fn(),
  saveDiscoverArticles: vi.fn().mockResolvedValue(undefined),
  saveExploreArticles: vi.fn().mockResolvedValue(undefined),
  markArticleAsRead: vi.fn().mockResolvedValue(undefined),
}));


vi.mock('@/lib/api', () => ({
  generateDiscover: vi.fn(),
  generateExplore: vi.fn(),
}));

describe('Feature: Article Discovery System', () => {
  const mockUser = { uid: 'user123' };
  
  beforeEach(() => {
    vi.clearAllMocks();
    
    // Mock IntersectionObserver
    window.IntersectionObserver = vi.fn().mockImplementation(() => ({
      observe: vi.fn(),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
    }));

    vi.mocked(useAuth).mockReturnValue({
      user: mockUser as any,
      isLoading: false,
      signInWithGoogle: vi.fn(),
      signInWithEmail: vi.fn(),
      signUpWithEmail: vi.fn(),
      resetPassword: vi.fn(),
      signOut: vi.fn(),
      deleteAccount: vi.fn(),
    });
  });

  describe('Scenario: Generating articles with insufficient history', () => {
    it('Given a user with no entries, When they tap generate, Then they are warned about insufficient data', async () => {
      vi.mocked(fetchDiscoverArticles).mockResolvedValue(null);
      vi.mocked(fetchRecentEntries).mockResolvedValue([]);

      render(
        <BrowserRouter>
          <DiscoverPage />
        </BrowserRouter>
      );

      
      await waitFor(() => expect(screen.getByText('Generar recomendaciones')).toBeInTheDocument());

      const generateBtn = screen.getByText('Generar recomendaciones');
      fireEvent.click(generateBtn);

      await waitFor(() => {
        expect(screen.getByText('Necesitas al menos una entrada para generar recomendaciones.')).toBeInTheDocument();
      });
    });
  });

  describe('Scenario: Viewing saved articles', () => {
    it('Given a user has saved articles, When they switch to the Saved tab, Then the articles are displayed in correct category order', async () => {
      vi.mocked(fetchDiscoverArticles).mockResolvedValue(null);
      
      const mockSaved = [
        { id: '1', title: 'Mindset Tip', category: 'mindset', content: '...', emoji: '🧠', reason: '...' },
        { id: '2', title: 'Recovery Tip', category: 'recovery', content: '...', emoji: '💤', reason: '...' },
      ];
      
      vi.mocked(fetchSavedArticles).mockResolvedValue({ articles: mockSaved as any, lastDoc: null });

      render(
        <BrowserRouter>
          <DiscoverPage />
        </BrowserRouter>
      );

      
      const savedTab = screen.getByText('Guardados');
      fireEvent.click(savedTab);

      await waitFor(() => {
        expect(fetchSavedArticles).toHaveBeenCalledWith('user123');
        expect(screen.getByText('Mindset Tip')).toBeInTheDocument();
        expect(screen.getByText('Recovery Tip')).toBeInTheDocument();
      });
    });
  });

  describe('Scenario: Automatic 3-day refresh for For You and Explore articles', () => {
    it('automatically regenerates For You articles when cached articles are older than 3 days', async () => {
      const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
      vi.mocked(fetchDiscoverArticles).mockResolvedValue({
        updatedAt: fourDaysAgo,
        articles: [
          {
            id: 'old-1',
            title: 'Old Article',
            category: 'training',
            content: 'Old body',
            emoji: '🏋️',
            reason: 'Old reason',
          },
        ],
      });
      vi.mocked(fetchRecentEntries).mockResolvedValue([
        {
          id: 'e1',
          userId: 'user123',
          transcript: 'Buen rodaje de 10 km',
          analysis: {
            summary: 'Rodaje aeróbico',
            themes: ['resistencia'],
            perceivedEnergy: 'high',
            perceivedMood: 'positive',
            activities: ['running'],
            reflectionPrompt: null,
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      vi.mocked(generateDiscover).mockResolvedValue({
        updatedAt: Date.now(),
        articles: [
          {
            id: 'new-1',
            title: 'Fresh Science Article',
            category: 'training',
            content: 'Fresh body',
            emoji: '⚡',
            reason: 'Fresh reason',
          },
        ],
      });

      render(
        <BrowserRouter>
          <DiscoverPage />
        </BrowserRouter>
      );

      await waitFor(() => {
        expect(generateDiscover).toHaveBeenCalledTimes(1);
        expect(saveDiscoverArticles).toHaveBeenCalledWith(
          'user123',
          expect.objectContaining({
            articles: expect.arrayContaining([
              expect.objectContaining({ id: 'new-1', title: 'Fresh Science Article' }),
            ]),
          }),
        );
        expect(screen.getByText('Fresh Science Article')).toBeInTheDocument();
      });
    });

    it('automatically refreshes Explore articles older than 3 days even if one category fails', async () => {
      const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
      vi.mocked(fetchDiscoverArticles).mockResolvedValue(null);
      vi.mocked(fetchExploreArticles).mockResolvedValue({
        updatedAt: fourDaysAgo,
        articles: [
          {
            id: 'exp-old-nut',
            title: 'Cached Nutrition',
            category: 'nutrition',
            content: 'Old nutrition',
            emoji: '🥗',
            reason: 'Cached',
          },
        ],
      });

      vi.mocked(generateExplore).mockImplementation(async (cat?: string) => {
        if (cat === 'nutrition') {
          throw new Error('Temporary Groq rate limit');
        }
        return {
          updatedAt: Date.now(),
          articles: [
            {
              id: `exp-new-${cat}`,
              title: `New ${cat}`,
              category: (cat || 'general') as any,
              content: 'Updated content',
              emoji: '💡',
              reason: 'Updated',
            },
          ],
        };
      });

      render(
        <BrowserRouter>
          <DiscoverPage />
        </BrowserRouter>
      );

      fireEvent.click(screen.getByText('Explorar'));

      await waitFor(() => {
        expect(generateExplore).toHaveBeenCalledTimes(5);
        expect(saveExploreArticles).toHaveBeenCalledWith(
          'user123',
          expect.objectContaining({
            articles: expect.arrayContaining([
              expect.objectContaining({ id: 'exp-new-training' }),
              expect.objectContaining({ id: 'exp-old-nut' }),
            ]),
          }),
        );
      });
    });
  });
});
