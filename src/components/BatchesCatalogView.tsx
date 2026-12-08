import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  ArrowRight,
  FolderSearch,
  AlertCircle,
  Check,
  Plus,
  X,
  Sparkles,
  Bookmark,
  ChevronDown,
} from 'lucide-react';
import { BatchItem, BatchesResponse } from '../services/spidyApi';
import { ResilientThumbnail } from './ResilientThumbnail';

const BATCHES_PAGE_SIZE = 15;

interface BatchesCatalogViewProps {
  batchesData: BatchesResponse;
  savedBatchIds: string[];
  onToggleSaveBatch: (batchId: string) => void;
  loading: boolean;
  error: string | null;
  activeFilter: 'all' | 'my';
  onFilterChange: (filter: 'all' | 'my') => void;
  onSelectBatch: (batch: BatchItem) => void;
}

export const BatchesCatalogView: React.FC<BatchesCatalogViewProps> = ({
  batchesData,
  savedBatchIds,
  onToggleSaveBatch,
  loading,
  error,
  activeFilter,
  onFilterChange,
  onSelectBatch,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState<number>(BATCHES_PAGE_SIZE);

  // Reset pagination to 15 whenever user switches between Latest and Enrolled tabs
  useEffect(() => {
    setVisibleCount(BATCHES_PAGE_SIZE);
  }, [activeFilter]);

  const savedSet = useMemo(() => new Set(savedBatchIds), [savedBatchIds]);

  const enrolledBatchesList = useMemo(
    () => batchesData.allBatches.filter((b) => savedSet.has(b.id)),
    [batchesData.allBatches, savedSet]
  );

  const sourceList = useMemo(() => {
    if (activeFilter === 'my') return enrolledBatchesList;
    return batchesData.allBatches;
  }, [activeFilter, batchesData.allBatches, enrolledBatchesList]);

  const isSearching = searchQuery.trim().length > 0;

  // Search across the entire batch catalog so any matching batch is found immediately
  const filteredBatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sourceList;
    const terms = q.split(/\s+/).filter(Boolean);
    const searchPool = activeFilter === 'my' ? sourceList : batchesData.allBatches;
    return searchPool.filter((b) => {
      const hay = `${b.title} ${b.id}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [sourceList, batchesData.allBatches, activeFilter, searchQuery]);

  // When not searching, show only `visibleCount` (15 at a time, +15 on each "More" click).
  // When searching, show all matching batches immediately so the user finds any batch right away.
  const displayedBatches = useMemo(() => {
    if (isSearching) {
      return filteredBatches;
    }
    return filteredBatches.slice(0, visibleCount);
  }, [filteredBatches, isSearching, visibleCount]);

  const hasMoreBatches = !isSearching && visibleCount < filteredBatches.length;

  return (
    <div className="mx-auto max-w-[90rem] px-4 py-7 sm:px-6">
      {/* Header & Controls Bar */}
      <div className="mb-8 flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
        {/* StudyBeePro Segmented Tabs: Latest | Enrolled */}
        <div className="flex w-full items-center gap-1.5 rounded-2xl border border-white/10 bg-[#130a1c]/85 p-1.5 backdrop-blur-md md:w-auto">
          <button
            type="button"
            onClick={() => onFilterChange('all')}
            className={`flex flex-1 items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition-all whitespace-nowrap shrink-0 sm:px-5 sm:text-sm md:flex-initial ${
              activeFilter === 'all'
                ? 'border-purple-500/40 bg-purple-500/15 text-white shadow-[0_0_15px_rgba(168,85,247,0.15)]'
                : 'border-transparent bg-transparent text-stone-400 hover:text-stone-200'
            }`}
          >
            <Sparkles className="h-4 w-4 text-purple-300" />
            <span>Latest</span>
            <span className="rounded-md border border-purple-400/25 bg-purple-500/25 px-2 py-0.5 font-mono text-[10px] font-black tabular-nums text-purple-200">
              {batchesData.allBatches.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onFilterChange('my')}
            className={`flex flex-1 items-center justify-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition-all whitespace-nowrap shrink-0 sm:px-5 sm:text-sm md:flex-initial ${
              activeFilter === 'my'
                ? 'border-purple-500/40 bg-purple-500/15 text-white shadow-[0_0_15px_rgba(168,85,247,0.15)]'
                : 'border-transparent bg-transparent text-stone-400 hover:text-stone-200'
            }`}
          >
            <Bookmark className="h-4 w-4" />
            <span>Enrolled</span>
            {enrolledBatchesList.length > 0 && (
              <span className="rounded-md border border-emerald-400/30 bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-black tabular-nums text-emerald-300">
                {enrolledBatchesList.length}
              </span>
            )}
          </button>
        </div>

        {/* Clean Search Input */}
        <div className="relative w-full md:w-[380px]">
          <Search className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-stone-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (!e.target.value.trim()) {
                setVisibleCount(BATCHES_PAGE_SIZE);
              }
            }}
            placeholder="Search batches..."
            className="w-full rounded-2xl border border-white/10 bg-[#130a1c]/85 py-3 pr-10 pl-11 text-sm text-white placeholder:text-stone-500 backdrop-blur-md transition-colors focus:border-purple-500/60 focus:bg-[#1a0f26] focus:outline-hidden"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setVisibleCount(BATCHES_PAGE_SIZE);
              }}
              className="absolute top-1/2 right-3.5 -translate-y-1/2 text-stone-400 hover:text-purple-300"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-6 flex items-center gap-3 rounded-2xl border border-red-500/30 bg-red-950/50 p-4 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Batch Cards Grid */}
      {loading ? (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
            <div
              key={n}
              className="overflow-hidden rounded-[20px] border border-white/10 bg-[#130a1c]"
            >
              <div className="aspect-video animate-pulse bg-purple-950/30" />
              <div className="space-y-3 p-5">
                <div className="h-4 w-5/6 animate-pulse rounded bg-white/5" />
                <div className="h-4 w-2/3 animate-pulse rounded bg-white/5" />
                <div className="mt-4 h-9 w-full animate-pulse rounded-xl bg-white/5" />
              </div>
            </div>
          ))}
        </div>
      ) : displayedBatches.length > 0 ? (
        <>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {displayedBatches.map((batch, idx) => {
              const isEnrolled = savedSet.has(batch.id);
              return (
                <div
                  key={batch.id}
                  onClick={() => onSelectBatch(batch)}
                  className="premium-card group relative flex cursor-pointer flex-col justify-between overflow-hidden rounded-[20px]"
                >
                  <div>
                    <ResilientThumbnail
                      src={batch.thumbnail}
                      alt={batch.title}
                      variant="batch"
                      priority={idx < BATCHES_PAGE_SIZE}
                      className="aspect-video w-full"
                    />

                    <div className="p-5 pb-3">
                      <h2 className="line-clamp-2 font-display text-sm font-bold leading-relaxed text-stone-100 transition-colors group-hover:text-purple-300 sm:text-[15px]">
                        {batch.title}
                      </h2>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-white/5 px-5 py-4">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSaveBatch(batch.id);
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-extrabold tracking-wider uppercase transition-all whitespace-nowrap shrink-0 ${
                        isEnrolled
                          ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                          : 'bg-gradient-to-r from-purple-600 to-violet-500 text-white shadow-[0_4px_15px_rgba(168,85,247,0.45)] hover:opacity-90'
                      }`}
                      title={isEnrolled ? 'Remove from Enrolled' : 'Enroll in this batch'}
                    >
                      {isEnrolled ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          <span>Enrolled</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-3.5 w-3.5" />
                          <span>Enroll</span>
                        </>
                      )}
                    </button>

                    <span className="inline-flex items-center gap-1.5 rounded-2xl bg-white px-4 py-2 text-xs font-extrabold tracking-wider text-black uppercase shadow-md transition-colors group-hover:bg-stone-200 whitespace-nowrap shrink-0">
                      <span>Study</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* "More" Button: Loads the next 15 batches smoothly on demand */}
          {hasMoreBatches && (
            <div className="mt-10 flex items-center justify-center">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + BATCHES_PAGE_SIZE)}
                className="group inline-flex items-center gap-2 rounded-2xl border border-purple-500/40 bg-gradient-to-r from-purple-600 to-violet-500 px-8 py-3.5 font-display text-sm font-extrabold tracking-wide text-white shadow-[0_8px_25px_rgba(168,85,247,0.4)] transition-all hover:scale-[1.02] hover:opacity-95 active:scale-95"
              >
                <span>More</span>
                <ChevronDown className="h-4 w-4 transition-transform duration-200 group-hover:translate-y-0.5" />
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-purple-500/15 bg-[#130a1c]/60 px-6 py-20 text-center">
          <div className="mb-5 flex h-20 w-20 items-center justify-center rounded-full border border-white/10 bg-[#130a1c] shadow-inner">
            <FolderSearch className="h-10 w-10 text-stone-500" />
          </div>
          <h3 className="font-display text-2xl font-black tracking-tight text-white">
            {activeFilter === 'my' && !searchQuery.trim()
              ? 'No Enrolled Batches'
              : 'No Batches Found'}
          </h3>
          <p className="mx-auto mt-2 max-w-xs text-sm text-stone-400">
            {activeFilter === 'my' && !searchQuery.trim()
              ? 'Tap + ENROLL on any batch card to save and access it here.'
              : 'Try adjusting your search terms or enroll in new batches to see them here.'}
          </p>
          {activeFilter !== 'all' && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                onFilterChange('all');
              }}
              className="mt-6 inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-purple-600 to-violet-500 px-6 py-3 text-xs font-extrabold tracking-wider text-white uppercase shadow-[0_6px_20px_rgba(168,85,247,0.35)] hover:opacity-90"
            >
              Browse Latest Batches
            </button>
          )}
        </div>
      )}
    </div>
  );
};
