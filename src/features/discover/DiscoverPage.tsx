import { useState, useEffect, useCallback, useRef } from 'react';
import { useLocation } from 'react-router';
import { RefreshCw, Sparkles, ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/features/auth/useAuth';
import { useProfileQuery } from '@/hooks/useQueries';
import {
  fetchDiscoverArticles,
  fetchRecentEntries,
  saveDiscoverArticles,
  fetchSavedArticles,
  saveArticle,
  removeSavedArticle,
  markArticleAsRead,
  fetchExploreArticles,
  saveExploreArticles,
  unlockAchievements,
} from '@/lib/firestore';
import { checkAchievements, ACHIEVEMENTS } from '@/lib/gamification';
import { generateDiscover, generateExplore } from '@/lib/api';
import { ArticleView } from '@/features/discover/ArticleView';
import { sanitizeImageUrl } from '@/components/SafeMarkdown';
import { vibrate } from '@/lib/vibrate';
import type { DiscoverArticle, DiscoverDocument } from '@/types/discover';

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

const CATEGORY_ORDER = ['training', 'recovery', 'mindset', 'nutrition'];

function sortArticles(articles: DiscoverArticle[]) {
  return [...articles].sort((a, b) => {
    return CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category);
  });
}

const CATEGORY_CONFIG: Record<string, { label: string; color: string }> = {
  recovery: { label: 'Recuperación', color: 'text-emerald-400' },
  training: { label: 'Entrenamiento', color: 'text-blue-400' },
  mindset: { label: 'Mentalidad', color: 'text-purple-400' },
  nutrition: { label: 'Nutrición', color: 'text-orange-400' },
  general: { label: 'Curiosidades', color: 'text-pink-400' },
};

export function DiscoverPage() {
  const { user } = useAuth();
  const { data: profile } = useProfileQuery();
  const location = useLocation();

  const [articles, setArticles] = useState<DiscoverArticle[]>([]);
  const [exploreArticles, setExploreArticles] = useState<DiscoverArticle[]>([]);
  const [showExploreGrid, setShowExploreGrid] = useState(true);
  const [savedArticles, setSavedArticles] = useState<DiscoverArticle[]>([]);
  const [activeTab, setActiveTab] = useState<'foryou' | 'explore' | 'saved'>('foryou');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [exploreUpdatedAt, setExploreUpdatedAt] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingExplore, setIsLoadingExplore] = useState(false);
  const [isLoadingSaved, setIsLoadingSaved] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isGeneratingExplore, setIsGeneratingExplore] = useState(false);

  const [savedLastDoc, setSavedLastDoc] = useState<any>(null);
  const [hasMoreSaved, setHasMoreSaved] = useState(false);
  const [isFetchingMoreSaved, setIsFetchingMoreSaved] = useState(false);
  const observerTarget = useRef<HTMLDivElement | null>(null);
  const [selectedArticle, setSelectedArticle] = useState<DiscoverArticle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exploreCategoryFilter, setExploreCategoryFilter] = useState<string | null>(null);

  // Ref to always hold the latest handleGenerate without stale closures
  const handleGenerateRef = useRef<((silent?: boolean) => Promise<void>) | null>(null);

  
  useEffect(() => {
    if (location.state?.navReset) {
      setSelectedArticle(null);
    }
  }, [location.state?.navReset]);

  const loadArticles = useCallback(async () => {
    if (!user) return;

    setIsLoading(true);
    setError(null);

    try {
      const cached = await fetchDiscoverArticles(user.uid);
      if (cached && cached.articles.length > 0) {
        setArticles(sortArticles(cached.articles));
        setUpdatedAt(cached.updatedAt);

        
        const age = Date.now() - cached.updatedAt;
        if (age > THREE_DAYS_MS) {
          handleGenerateRef.current?.(true); 
        }
      }
    } catch (e) {
      toast.error('Error al cargar los artículos.');
      setError('Error al cargar los artículos.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  const loadSavedArticles = useCallback(async () => {
    if (!user) return;
    setIsLoadingSaved(true);
    try {
      const { articles, lastDoc } = await fetchSavedArticles(user.uid);
      setSavedArticles(articles);
      setSavedLastDoc(lastDoc);
      setHasMoreSaved(articles.length === 6);
      } catch (e) {
        toast.error('Error al cargar recomendaciones.');
      } finally {
      setIsLoadingSaved(false);
    }
  }, [user]);

  const loadMoreSavedArticles = useCallback(async () => {
    if (!user || !hasMoreSaved || isFetchingMoreSaved || !savedLastDoc) return;
    setIsFetchingMoreSaved(true);
    try {
      const { articles, lastDoc } = await fetchSavedArticles(user.uid, savedLastDoc);
      setSavedArticles((prev) => [...prev, ...articles]);
      setSavedLastDoc(lastDoc);
      setHasMoreSaved(articles.length === 6);
    } catch (e) {
      toast.error('Error al cargar más artículos guardados.');
    } finally {
      setIsFetchingMoreSaved(false);
    }
  }, [user, hasMoreSaved, isFetchingMoreSaved, savedLastDoc]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasMoreSaved && !isFetchingMoreSaved && activeTab === 'saved') {
          loadMoreSavedArticles();
        }
      },
      { threshold: 0.1 }
    );

    if (observerTarget.current) {
      observer.observe(observerTarget.current);
    }

    return () => {
      if (observerTarget.current) {
        observer.unobserve(observerTarget.current);
      }
    };
  }, [hasMoreSaved, isFetchingMoreSaved, loadMoreSavedArticles, activeTab]);

  useEffect(() => {
    loadArticles();
  }, [loadArticles]);

  useEffect(() => {
    window.scrollTo(0, 0);
    if (activeTab === 'saved') {
      loadSavedArticles();
    }
  }, [activeTab, loadSavedArticles]);

  const handleGenerate = useCallback(
    async (silent = false) => {
      if (!user) return;

      if (!silent) {
        setIsGenerating(true);
        setError(null);
      }

      try {
        const recentEntries = await fetchRecentEntries(user.uid, 3);

        if (recentEntries.length === 0) {
          if (!silent) {
            setError('Necesitas al menos una entrada para generar recomendaciones.');
          }
          setIsGenerating(false);
          return;
        }

        const simplifiedEntries = recentEntries.map((e) => ({
          transcript: e.transcript || '',
          summary: e.analysis?.summary || '',
          themes: e.analysis?.themes || [],
          activities: e.analysis?.activities || [],
          energy: e.analysis?.perceivedEnergy,
          mood: e.analysis?.perceivedMood,
          date: e.createdAt?.toISOString ? e.createdAt.toISOString() : new Date(e.createdAt || Date.now()).toISOString(),
        }));

        const result = await generateDiscover(simplifiedEntries, profile);

        const discoverDoc: DiscoverDocument = {
          articles: result.articles as DiscoverArticle[],
          updatedAt: result.updatedAt,
        };

        await saveDiscoverArticles(user.uid, discoverDoc);

        setArticles(sortArticles(discoverDoc.articles));
        setUpdatedAt(discoverDoc.updatedAt);

        if (!silent) {
          toast.success('Recomendaciones actualizadas.');
        }
      } catch (e) {
        if (!silent) {
          setError('Error al generar recomendaciones. Inténtalo de nuevo.');
          toast.error('Error al generar recomendaciones.');
        }
      } finally {
        setIsGenerating(false);
      }
    },
    [user, profile],
  );

  // Keep ref in sync so loadArticles always calls the latest version
  useEffect(() => {
    handleGenerateRef.current = handleGenerate;
  }, [handleGenerate]);

  const handleAutoUpdateExplore = useCallback(async () => {
    if (!user) return;
    try {
      const cats = ['training', 'nutrition', 'mindset', 'recovery', 'general'];
      const settled = await Promise.allSettled(cats.map((cat) => generateExplore(cat)));
      const updatedByCategory = new Map<string, DiscoverArticle[]>();

      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          const cat = cats[idx]!;
          updatedByCategory.set(cat, res.value.articles as DiscoverArticle[]);
        }
      });

      if (updatedByCategory.size === 0) return;

      setExploreArticles((prevExplore) => {
        const preserved = prevExplore.filter((a) => !updatedByCategory.has(a.category));
        const merged = [...Array.from(updatedByCategory.values()).flat(), ...preserved];
        const now = Date.now();
        const docToSave: DiscoverDocument = {
          articles: merged,
          updatedAt: now,
        };
        saveExploreArticles(user.uid, docToSave).catch(() => {});
        setExploreUpdatedAt(now);
        return sortArticles(merged);
      });
    } catch {
      // Keep cached explore articles if background refresh fails
    }
  }, [user]);

  const handleGenerateExplore = useCallback(
    async (silent = false, category?: string) => {
      if (!user) return;
      if (!silent) {
        setIsGeneratingExplore(true);
        setError(null);
      }
      try {
        const result = await generateExplore(category);
        const newArticles = result.articles as DiscoverArticle[];
        
        setExploreArticles(prevExplore => {
          let mergedArticles = [...prevExplore];
          
          if (category) {
            mergedArticles = mergedArticles.filter(a => a.category !== category);
            mergedArticles = [...newArticles, ...mergedArticles];
          } else {
            mergedArticles = [...newArticles, ...mergedArticles];
            
            const grouped: Record<string, DiscoverArticle[]> = {};
            for (const article of mergedArticles) {
              const catArr = grouped[article.category] || [];
              if (catArr.length < 4) {
                catArr.push(article);
              }
              grouped[article.category] = catArr;
            }
            mergedArticles = Object.values(grouped).flat();
          }

          const docToSave: DiscoverDocument = {
            articles: mergedArticles,
            updatedAt: result.updatedAt,
          };
          // Fire-and-forget save to Firestore
          saveExploreArticles(user.uid, docToSave).catch(() => {});

          setExploreUpdatedAt(docToSave.updatedAt);
          setShowExploreGrid(false);
          return sortArticles(docToSave.articles);
        });
      } catch (e) {
        if (!silent) {
          toast.error('Error al generar exploración.');
          setError('Error al generar exploración. Inténtalo de nuevo.');
        }
      } finally {
        setIsGeneratingExplore(false);
      }
    },
    [user],
  );

  const loadExploreArticles = useCallback(async () => {
    if (!user) return;
    setIsLoadingExplore(true);
    setError(null);
    try {
      const cached = await fetchExploreArticles(user.uid);
      if (cached && cached.articles.length > 0) {
        setExploreArticles(sortArticles(cached.articles));
        setExploreUpdatedAt(cached.updatedAt);
        const age = Date.now() - cached.updatedAt;
        if (age > THREE_DAYS_MS) {
          handleAutoUpdateExplore(); 
        }
      } else {
        handleGenerateExplore(false);
      }
    } catch (e) {
      toast.error('Error al cargar exploración.');
      setError('Error al cargar exploración.');
    } finally {
      setIsLoadingExplore(false);
    }
  }, [user, handleAutoUpdateExplore, handleGenerateExplore]);

  useEffect(() => {
    if (activeTab === 'explore' && exploreArticles.length === 0) {
      loadExploreArticles();
    }
  }, [activeTab, exploreArticles.length, loadExploreArticles]);

  const handleToggleSave = useCallback(
    async (article: DiscoverArticle) => {
      if (!user) return;
      const isSaved = savedArticles.some((a) => a.id === article.id);

      
      if (isSaved) {
        setSavedArticles((prev) => prev.filter((a) => a.id !== article.id));
        try {
          await removeSavedArticle(user.uid, article.id);
          toast.info('Artículo eliminado de guardados');
        } catch (e) {
          toast.error('Error al quitar de guardados.');
          setSavedArticles((prev) => [...prev, article]); 
        }
      } else {
        setSavedArticles((prev) => [...prev, article]);
        try {
          await saveArticle(user.uid, article);
          toast.success('Artículo guardado correctamente');
          
          if (profile) {
            const newUnlocks = checkAchievements(profile.achievements || [], {
              savedArticlesCount: savedArticles.length + 1
            });
            if (newUnlocks.length > 0) {
              await unlockAchievements(user.uid, newUnlocks);
              newUnlocks.forEach(id => {
                const ach = ACHIEVEMENTS[id];
                toast.success(`🏆 ¡Logro desbloqueado: ${ach?.title}!`, { duration: 5000 });
              });
            }
          }
        } catch (e) {
          toast.error('Error al guardar artículo.');
          setSavedArticles((prev) => prev.filter((a) => a.id !== article.id)); 
        }
      }
    },
    [user, savedArticles],
  );

  const handleArticleClick = async (article: DiscoverArticle) => {
    setSelectedArticle(article);
    
    if (!article.isRead && activeTab === 'foryou' && user) {
      
      setArticles(prev => prev.map(a => a.id === article.id ? { ...a, isRead: true } : a));
      await markArticleAsRead(user.uid, article.id).catch(() => {});
    }
  };

  if (selectedArticle) {
    const isSaved = savedArticles.some((a) => a.id === selectedArticle.id);
    return (
      <ArticleView
        article={selectedArticle}
        isSaved={isSaved}
        onToggleSave={() => handleToggleSave(selectedArticle)}
        onBack={() => setSelectedArticle(null)}
      />
    );
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col bg-background">
      <header className="glass sticky top-0 z-20 border-b border-border/40 px-5 pt-3.5 pb-2">
        <div className="flex items-center justify-between mb-2">
          <div>
            <h1 className="text-lg font-extrabold text-gradient tracking-tight">Discover</h1>
            <p className="mt-0.5 text-[13px] text-muted-foreground/80">
              Ciencia y recursos para ti
            </p>
          </div>
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => setActiveTab('foryou')}
            className={`flex-1 rounded-lg py-2 text-xs font-semibold transition-colors ${
              activeTab === 'foryou'
                ? 'bg-primary text-primary-foreground'
                : 'bg-primary/5 text-primary/70 hover:bg-primary/10'
            }`}
          >
            Para ti
          </button>
          <button
            onClick={() => {
              setActiveTab('explore');
              setShowExploreGrid(true);
            }}
            className={`flex-1 rounded-lg py-2 text-xs font-semibold transition-colors ${
              activeTab === 'explore'
                ? 'bg-primary text-primary-foreground'
                : 'bg-primary/5 text-primary/70 hover:bg-primary/10'
            }`}
          >
            Explorar
          </button>
          <button
            onClick={() => setActiveTab('saved')}
            className={`flex-1 rounded-lg py-2 text-xs font-semibold transition-colors ${
              activeTab === 'saved'
                ? 'bg-primary text-primary-foreground'
                : 'bg-primary/5 text-primary/70 hover:bg-primary/10'
            }`}
          >
            Guardados
          </button>
        </div>
      </header>

      <main className="flex-1 px-5 py-6">
        {error && (
          <div className="mb-5 animate-scale-in rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3">
            <p className="text-sm text-destructive">{error}</p>
          </div>
        )}

        {((activeTab === 'foryou' && isLoading) || (activeTab === 'explore' && isLoadingExplore) || (activeTab === 'saved' && isLoadingSaved)) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-8 w-full">
            <Skeleton className="h-32 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-2xl" />
          </div>
        )}



        {activeTab === 'foryou' && !isLoading && !isGenerating && articles.length === 0 && (
          <div className="flex flex-col items-center gap-6 pt-12 animate-fade-in">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-primary/10">
              <Sparkles className="h-8 w-8 text-primary" />
            </div>
            <div className="text-center">
              <h2 className="text-base font-semibold text-foreground">Aún no hay recomendaciones</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Genera artículos personalizados según tu historial de entrenamiento.
              </p>
            </div>
            <Button
              onClick={() => {
                vibrate(50);
                handleGenerate(false);
              }}
              className="rounded-xl bg-primary px-6 py-5 font-semibold text-primary-foreground"
            >
              <Sparkles className="mr-2 h-4 w-4" />
              Generar recomendaciones
            </Button>
          </div>
        )}

        {activeTab === 'explore' && showExploreGrid && (
          <div className="px-5 pt-6 pb-2 animate-fade-in">
            <h2 className="text-xl font-bold text-foreground mb-4">Categorías</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
              {[
                { id: 'training', label: 'Entrenamiento', emoji: '🏋️', bg: 'bg-blue-500/10', color: 'text-blue-500' },
                { id: 'nutrition', label: 'Nutrición', emoji: '🥗', bg: 'bg-orange-500/10', color: 'text-orange-500' },
                { id: 'mindset', label: 'Mentalidad', emoji: '🧠', bg: 'bg-purple-500/10', color: 'text-purple-500' },
                { id: 'recovery', label: 'Recuperación', emoji: '🧘', bg: 'bg-emerald-500/10', color: 'text-emerald-500' },
              ].map(cat => (
                <button
                  key={cat.id}
                  onClick={() => {
                    vibrate(50);
                    const hasArticles = exploreArticles.some(a => a.category === cat.id);
                    setExploreCategoryFilter(cat.id);
                    if (hasArticles) {
                      setShowExploreGrid(false);
                    } else {
                      handleGenerateExplore(false, cat.id);
                    }
                  }}
                  className={`flex flex-col items-center justify-center gap-3 rounded-2xl border border-border/40 p-4 text-center transition-all hover:border-primary/50 active:scale-95 aspect-square ${cat.bg}`}
                >
                  <span className="text-4xl mb-2">{cat.emoji}</span>
                  <span className={`text-sm font-bold ${cat.color}`}>{cat.label}</span>
                </button>
              ))}
            </div>
            
            <div className="flex items-center gap-4 mb-6">
              <hr className="flex-1 border-border/40" />
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">O</span>
              <hr className="flex-1 border-border/40" />
            </div>

            <Button
              variant="outline"
              onClick={() => {
                vibrate([50, 50]);
                const hasArticles = exploreArticles.some(a => a.category === 'general');
                setExploreCategoryFilter('general');
                if (hasArticles) {
                  setShowExploreGrid(false);
                } else {
                  handleGenerateExplore(false, 'general');
                }
              }}
              disabled={isGeneratingExplore}
              className="group w-full justify-center gap-2 rounded-xl py-6 font-semibold whitespace-normal h-auto break-words leading-tight hover:text-white dark:hover:text-white"
            >
              <Sparkles className="h-5 w-5 text-primary transition-colors group-hover:text-white dark:group-hover:text-white shrink-0" />
              <span>Descubre más artículos interesantes</span>
            </Button>
          </div>
        )}

        {activeTab === 'explore' && !isLoadingExplore && !isGeneratingExplore && exploreArticles.length === 0 && (
          <div className="flex flex-col items-center gap-4 pt-12 animate-fade-in px-5 text-center">
            <p className="text-sm text-muted-foreground">
              Selecciona una categoría arriba o déjate sorprender para descubrir nuevos artículos.
            </p>
          </div>
        )}

        {activeTab === 'saved' && !isLoadingSaved && savedArticles.length === 0 && (
          <div className="flex flex-col items-center gap-6 pt-12 animate-fade-in text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-primary/10">
              <span className="text-3xl">🔖</span>
            </div>
            <div>
              <h2 className="text-base font-semibold text-foreground">Aún no has guardado nada</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Toca el icono de guardar en cualquier artículo para tenerlo a mano aquí.
              </p>
            </div>
          </div>
        )}

        {((activeTab === 'foryou' && !isLoading && (articles.length > 0 || isGenerating)) ||
          (activeTab === 'explore' && !showExploreGrid && !isLoadingExplore) ||
          (activeTab === 'saved' && !isLoadingSaved && savedArticles.length > 0)) && (
          <div className="space-y-4 animate-slide-up">
            {activeTab === 'explore' && !showExploreGrid && (
              <div className="flex flex-col gap-4 mb-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setShowExploreGrid(true);
                    setExploreCategoryFilter(null);
                  }}
                  className="-ml-2 w-fit text-muted-foreground hover:bg-[#2bd4bd] hover:text-white transition-colors"
                >
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  Volver a categorías
                </Button>
                {exploreCategoryFilter && (
                  <Button
                    variant="outline"
                    onClick={() => handleGenerateExplore(false, exploreCategoryFilter)}
                    disabled={isGeneratingExplore}
                    className="group w-full justify-center gap-2 rounded-xl py-6 font-semibold shadow-sm transition-all hover:bg-primary hover:border-primary hover:shadow-md"
                  >
                    <RefreshCw className={`h-5 w-5 text-muted-foreground transition-colors group-hover:text-primary-foreground ${isGeneratingExplore ? 'animate-spin text-primary-foreground' : ''}`} />
                    <span className="text-foreground transition-colors group-hover:text-primary-foreground">
                      Actualizar artículos de {CATEGORY_CONFIG[exploreCategoryFilter]?.label.toLowerCase() || 'esta categoría'}
                    </span>
                  </Button>
                )}
              </div>
            )}
            
            {activeTab === 'foryou' && (
              <div className="flex flex-col gap-4 mb-2">
                <Button
                  variant="outline"
                  onClick={() => handleGenerate(false)}
                  disabled={isGenerating}
                  className="group w-full justify-center gap-2 rounded-xl py-6 font-semibold shadow-sm transition-all hover:bg-primary hover:border-primary hover:shadow-md"
                >
                  <RefreshCw className={`h-5 w-5 text-muted-foreground transition-colors group-hover:text-primary-foreground ${isGenerating ? 'animate-spin text-primary-foreground' : ''}`} />
                  <span className="text-foreground transition-colors group-hover:text-primary-foreground">
                    Actualizar recomendaciones "Para ti"
                  </span>
                </Button>
                {updatedAt && (
                  <p className="text-xs text-muted-foreground/60">
                    Última actualización: {new Date(updatedAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })}
                  </p>
                )}
              </div>
            )}
            {activeTab === 'explore' && exploreUpdatedAt && (
              <p className="text-xs text-muted-foreground/60">
                Última actualización: {new Date(exploreUpdatedAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })}
              </p>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {((activeTab === 'foryou' && isGenerating) || (activeTab === 'explore' && isGeneratingExplore)) ? (
                <>
                  <Skeleton className="h-40 w-full rounded-2xl" />
                  <Skeleton className="h-40 w-full rounded-2xl" />
                  <Skeleton className="h-40 w-full rounded-2xl" />
                  <Skeleton className="h-40 w-full rounded-2xl" />
                </>
              ) : (
                (activeTab === 'foryou' ? articles : activeTab === 'explore' && !showExploreGrid ? (exploreCategoryFilter ? exploreArticles.filter(a => a.category === exploreCategoryFilter) : exploreArticles) : savedArticles).map((article) => {
              const catConfig = CATEGORY_CONFIG[article.category] ?? {
                label: article.category,
                color: 'text-muted-foreground',
              };

              const safeArticleImageUrl = sanitizeImageUrl(article.imageUrl);
              if (activeTab === 'explore' && safeArticleImageUrl) {
                return (
                  <button
                    key={article.id}
                    onClick={() => handleArticleClick(article)}
                    className="group relative w-full overflow-hidden rounded-2xl border border-border/40 bg-card/50 backdrop-blur-sm text-left transition-all hover:border-primary/50 active:scale-[0.98] p-4 flex gap-4"
                  >
                    <div className="flex-1 flex flex-col justify-center min-w-0">
                      <div className="mb-2 flex items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-background/50 text-xs">
                          {article.emoji}
                        </span>
                        <span className={`text-[10px] font-bold uppercase tracking-widest ${catConfig.color} truncate`}>
                          {catConfig.label}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold text-foreground line-clamp-3 leading-tight">
                        {article.title}
                      </h3>
                      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground line-clamp-4">
                        {article.reason}
                      </p>
                    </div>
                    <div className="w-24 h-28 shrink-0 rounded-xl overflow-hidden bg-muted">
                      <img src={safeArticleImageUrl} alt="" className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105" />
                    </div>
                  </button>
                );
              }

              return (
                <button
                  key={article.id}
                  onClick={() => handleArticleClick(article)}
                  className="group w-full rounded-2xl border border-border/40 bg-card/50 p-5 text-left backdrop-blur-sm transition-all hover:border-primary/30 hover:bg-primary/5 active:scale-[0.98]"
                >
                  <div className="flex items-start gap-4">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-xl">
                      {article.emoji}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-bold uppercase tracking-widest ${catConfig.color}`}>
                          {catConfig.label}
                        </span>
                        {activeTab === 'foryou' && (
                          <span className={`ml-auto text-[10px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full ${
                            article.isRead 
                              ? 'text-muted-foreground/60' 
                              : 'bg-primary/20 text-primary animate-pulse'
                          }`}>
                            {article.isRead ? '✓ Leído' : 'Nuevo'}
                          </span>
                        )}
                      </div>
                      <h3 className="mt-1 text-sm font-semibold text-foreground line-clamp-3">
                        {article.title}
                      </h3>
                      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground line-clamp-4">
                        {article.reason}
                      </p>
                    </div>
                    <ArrowLeft className="mt-1 h-4 w-4 shrink-0 rotate-180 text-muted-foreground/40 transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </div>
                </button>
              );
                })
              )}
            </div>

          {activeTab === 'saved' && hasMoreSaved && (
            <div ref={observerTarget} className="py-8 flex justify-center items-center w-full">
              {isFetchingMoreSaved ? (
                <RefreshCw className="h-6 w-6 animate-spin text-primary" />
              ) : (
                <span className="text-sm text-muted-foreground animate-pulse">Cargando más...</span>
              )}
            </div>
          )}
        </div>
      )}
      </main>
    </div>
  );
}
