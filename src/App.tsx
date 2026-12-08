import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LogOut, Phone, User } from 'lucide-react';
import {
  BatchItem,
  BatchesResponse,
  StudentUser,
  fetchBatchesCatalog,
  fetchCurrentUser,
  getSavedBatchIds,
  getStoredToken,
  getStoredUser,
  logoutStudent,
  onUnauthorized,
  toggleSavedBatchId,
} from './services/spidyApi';
import { LoginView } from './components/LoginView';
import { BatchesCatalogView } from './components/BatchesCatalogView';
import { BatchWorkspace } from './components/BatchWorkspace';
import { ActiveVideoLecture, VideoPlayerModal } from './components/VideoPlayerModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import logoImg from './logo.jpg';

type NavSection = 'batches' | 'my-batches';

export default function App() {
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [user, setUser] = useState<StudentUser | null>(() => getStoredUser());
  const [savedBatchIds, setSavedBatchIds] = useState<string[]>(() => getSavedBatchIds());

  const [activeNav, setActiveNav] = useState<NavSection>('batches');
  const [selectedBatch, setSelectedBatch] = useState<BatchItem | null>(null);

  // Profile popover state
  const [showProfileMenu, setShowProfileMenu] = useState<boolean>(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  // Pending actions gated behind Sign In
  const [showLoginModal, setShowLoginModal] = useState<boolean>(false);
  const [pendingBatch, setPendingBatch] = useState<BatchItem | null>(null);
  const [pendingEnrollBatchId, setPendingEnrollBatchId] = useState<string | null>(null);

  // Batches Catalog State
  const [batchesData, setBatchesData] = useState<BatchesResponse>({
    allBatches: [],
    myBatches: [],
    newBatches: [],
    workingCount: 0,
  });
  const [batchesFilter, setBatchesFilter] = useState<'all' | 'my'>('all');
  const [loadingBatches, setLoadingBatches] = useState<boolean>(false);
  const [batchesError, setBatchesError] = useState<string | null>(null);

  // Global Media Modal
  const [activeVideoLecture, setActiveVideoLecture] = useState<ActiveVideoLecture | null>(
    null
  );

  const isAuthenticated = Boolean(token && user);

  // Close profile menu when clicking outside
  useEffect(() => {
    if (!showProfileMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setShowProfileMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showProfileMenu]);

  // Listen for 401 Unauthorized responses across protected API calls
  useEffect(() => {
    const unsubscribe = onUnauthorized(() => {
      setToken(null);
      setUser(null);
      setSelectedBatch(null);
      setActiveVideoLecture(null);
      setShowProfileMenu(false);
      setActiveNav('batches');
      setShowLoginModal(true);
    });
    return unsubscribe;
  }, []);

  const loadCatalogAndVerifySession = useCallback(async () => {
    setLoadingBatches((prev) => (batchesData.allBatches.length === 0 ? true : prev));
    setBatchesError(null);

    const [userResult, catalogResult] = await Promise.allSettled([
      fetchCurrentUser(true),
      fetchBatchesCatalog(),
    ]);

    if (userResult.status === 'fulfilled' && userResult.value) {
      setUser(userResult.value);
      const activeTok = getStoredToken();
      if (activeTok) {
        setToken(activeTok);
      }
    }

    if (catalogResult.status === 'fulfilled') {
      setBatchesData(catalogResult.value);
    } else {
      const reason = catalogResult.reason;
      setBatchesError(
        reason instanceof Error ? reason.message : 'Unable to load batches catalog.'
      );
    }

    setLoadingBatches(false);
  }, [batchesData.allBatches.length]);

  // Load batches immediately on initial page open
  useEffect(() => {
    loadCatalogAndVerifySession();
  }, [loadCatalogAndVerifySession]);

  const handleLoginSuccess = (loggedInUser: StudentUser, newToken: string) => {
    setUser(loggedInUser);
    setToken(newToken);
    setShowLoginModal(false);

    if (pendingEnrollBatchId) {
      const currentSaved = getSavedBatchIds();
      if (!currentSaved.includes(pendingEnrollBatchId)) {
        setSavedBatchIds(toggleSavedBatchId(pendingEnrollBatchId));
      }
      setPendingEnrollBatchId(null);
    }

    if (pendingBatch) {
      setSelectedBatch(pendingBatch);
      setPendingBatch(null);
    }
  };

  const handleLogout = async () => {
    setShowProfileMenu(false);
    await logoutStudent();
    setToken(null);
    setUser(null);
    setSelectedBatch(null);
    setActiveVideoLecture(null);
    setPendingBatch(null);
    setPendingEnrollBatchId(null);
    setActiveNav('batches');
    setBatchesFilter('all');
  };

  const handleSelectBatch = (batch: BatchItem) => {
    if (!isAuthenticated) {
      setPendingBatch(batch);
      setPendingEnrollBatchId(null);
      setShowLoginModal(true);
      return;
    }
    setSelectedBatch(batch);
  };

  const handleNavigate = (section: NavSection) => {
    setSelectedBatch(null);
    setActiveNav(section);
    setBatchesFilter(section === 'my-batches' ? 'my' : 'all');
  };

  const handleToggleSaveBatch = (batchId: string) => {
    if (!isAuthenticated) {
      setPendingEnrollBatchId(batchId);
      setPendingBatch(null);
      setShowLoginModal(true);
      return;
    }
    setSavedBatchIds(toggleSavedBatchId(batchId));
  };

  const visibleSavedBatchIds = isAuthenticated ? savedBatchIds : [];
  const displayName = user?.name?.trim() || 'Student';
  const displayPhone = user?.phone?.trim() || user?.userid?.trim() || 'Logged In';
  const userInitial = displayName.charAt(0).toUpperCase() || 'S';

  return (
    <div className="page-bg flex min-h-screen flex-col text-stone-200">
      {/* Clean 3-Zone Top Navigation Bar */}
      <header className="nav-glass sticky top-0 z-30 flex h-[68px] items-center justify-between gap-6 px-4 sm:px-6">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            handleNavigate('batches');
          }}
          className="flex items-center gap-2.5 font-display text-lg font-extrabold tracking-wide text-white whitespace-nowrap shrink-0"
        >
          <img
            src={logoImg}
            alt="Study Bee Logo"
            className="h-9 w-9 rounded-xl border border-amber-400/30 object-cover shadow-[0_0_14px_rgba(245,158,11,0.3)]"
          />
          <span>
            STUDY <span className="text-purple-400">BEE</span>
          </span>
        </a>

        {/* Desktop Nav Links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-semibold text-stone-400">
          <button
            type="button"
            onClick={() => handleNavigate('batches')}
            className={`transition-colors hover:text-white hover:underline underline-offset-4 whitespace-nowrap shrink-0 ${
              activeNav === 'batches' && !selectedBatch ? 'text-purple-300 underline' : ''
            }`}
          >
            Latest
          </button>
          <button
            type="button"
            onClick={() => handleNavigate('my-batches')}
            className={`transition-colors hover:text-white hover:underline underline-offset-4 whitespace-nowrap shrink-0 ${
              activeNav === 'my-batches' && !selectedBatch ? 'text-purple-300 underline' : ''
            }`}
          >
            Enrolled{visibleSavedBatchIds.length > 0 ? ` (${visibleSavedBatchIds.length})` : ''}
          </button>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          {isAuthenticated ? (
            <div ref={profileMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setShowProfileMenu((prev) => !prev)}
                aria-label="Open Student Profile"
                className="relative flex h-10 w-10 items-center justify-center rounded-full border-2 border-purple-400/60 bg-gradient-to-br from-purple-600 to-violet-700 font-display text-sm font-extrabold text-white shadow-[0_0_16px_rgba(168,85,247,0.45)] transition-transform hover:scale-105 focus:outline-none"
              >
                <span>{userInitial}</span>
                <span className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full border-2 border-[#09050d] bg-emerald-400" />
              </button>

              {showProfileMenu && (
                <div className="absolute top-12 right-0 z-50 w-64 overflow-hidden rounded-2xl border border-purple-500/30 bg-[#140a1f]/95 p-4 shadow-2xl shadow-black/80 backdrop-blur-xl">
                  <div className="flex items-center gap-3 border-b border-white/10 pb-3.5">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-purple-400/40 bg-gradient-to-br from-purple-600 to-violet-600 font-display text-base font-extrabold text-white shadow-inner">
                      <User className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-sm font-bold text-white">
                        {displayName}
                      </p>
                      <div className="mt-1 flex items-center gap-1.5 font-mono text-xs font-semibold text-purple-300">
                        <Phone className="h-3 w-3 shrink-0 text-purple-400" />
                        <span className="truncate">{displayPhone}</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between px-1 text-[11px] font-medium text-stone-400">
                    <span className="inline-flex items-center gap-1.5 text-emerald-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      Active Session
                    </span>
                    <span>Enrolled: {visibleSavedBatchIds.length}</span>
                  </div>

                  <button
                    type="button"
                    onClick={handleLogout}
                    className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-bold text-red-300 transition-colors hover:border-red-400/50 hover:bg-red-500/20 hover:text-white"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setPendingBatch(null);
                setPendingEnrollBatchId(null);
                setShowLoginModal(true);
              }}
              className="rounded-xl bg-gradient-to-r from-purple-600 to-violet-500 px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex-1">
        {isAuthenticated && selectedBatch ? (
          <ErrorBoundary
            key={`batch-${selectedBatch.id}`}
            onReset={() => setSelectedBatch(null)}
          >
            <BatchWorkspace
              key={selectedBatch.id}
              batch={selectedBatch}
              onBackToBatches={() => setSelectedBatch(null)}
              onPlayVideo={(lecture) => setActiveVideoLecture(lecture)}
            />
          </ErrorBoundary>
        ) : (
          <ErrorBoundary key="catalog-view">
            <BatchesCatalogView
              batchesData={batchesData}
              savedBatchIds={visibleSavedBatchIds}
              onToggleSaveBatch={handleToggleSaveBatch}
              loading={loadingBatches}
              error={batchesError}
              activeFilter={batchesFilter}
              onFilterChange={(f) => {
                setBatchesFilter(f);
                setActiveNav(f === 'my' ? 'my-batches' : 'batches');
              }}
              onSelectBatch={handleSelectBatch}
            />
          </ErrorBoundary>
        )}
      </div>

      {/* Mobile Number + Password Login Modal */}
      {showLoginModal && !isAuthenticated && (
        <LoginView
          pendingBatchTitle={pendingBatch?.title}
          onClose={() => {
            setShowLoginModal(false);
            setPendingBatch(null);
            setPendingEnrollBatchId(null);
          }}
          onLoginSuccess={handleLoginSuccess}
        />
      )}

      {/* Global HLS & YouTube Video Player Modal */}
      <ErrorBoundary
        key={activeVideoLecture ? `player-${activeVideoLecture.videoId}` : 'player-idle'}
        onReset={() => setActiveVideoLecture(null)}
      >
        <VideoPlayerModal
          lecture={activeVideoLecture}
          onClose={() => setActiveVideoLecture(null)}
        />
      </ErrorBoundary>
    </div>
  );
}
