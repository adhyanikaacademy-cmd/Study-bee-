import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Folder,
  Play,
  FileText,
  Radio,
  AlertCircle,
  Clock,
  Loader2,
} from 'lucide-react';
import {
  AttachedPdf,
  BatchItem,
  FolderContentItem,
  LiveClassesResponse,
  classifyLiveClasses,
  fetchBatchFolderContents,
  fetchLiveClasses,
} from '../services/spidyApi';
import { ActiveVideoLecture } from './VideoPlayerModal';
import { ResilientThumbnail } from './ResilientThumbnail';

interface BatchWorkspaceProps {
  batch: BatchItem;
  onBackToBatches: () => void;
  onPlayVideo: (lecture: ActiveVideoLecture) => void;
}

interface FolderLevel {
  id: string;
  title: string;
}

export const BatchWorkspace: React.FC<BatchWorkspaceProps> = ({
  batch,
  onBackToBatches,
  onPlayVideo,
}) => {
  const [activeTab, setActiveTab] = useState<'content' | 'live'>('content');

  // Recursive folder stack (starts at parent_id = -1)
  const [folderStack, setFolderStack] = useState<FolderLevel[]>([
    { id: '-1', title: batch.title },
  ]);
  const [folderItems, setFolderItems] = useState<FolderContentItem[]>([]);
  const [loadingFolder, setLoadingFolder] = useState<boolean>(true);
  const [folderError, setFolderError] = useState<string | null>(null);

  // Live classes state
  const [liveSubTab, setLiveSubTab] = useState<'live' | 'upcoming' | 'completed'>('live');
  const [liveData, setLiveData] = useState<LiveClassesResponse>({
    live: [],
    upcoming: [],
    completed: [],
    totalPrevious: 0,
  });
  const [loadingLive, setLoadingLive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const initialLiveLoadedRef = React.useRef<boolean>(false);
  const liveSubTabRef = React.useRef<'live' | 'upcoming' | 'completed'>('live');
  liveSubTabRef.current = liveSubTab;

  // Monotonic request IDs prevent stale responses from an older batch/folder from overwriting the active view
  const folderRequestIdRef = React.useRef<number>(0);
  const liveRequestIdRef = React.useRef<number>(0);
  const activeBatchIdRef = React.useRef<string>(batch.id);
  activeBatchIdRef.current = batch.id;

  const currentFolder = folderStack[folderStack.length - 1] || {
    id: '-1',
    title: batch?.title || 'Batch',
  };

  const loadFolderLevel = async (parentId: string, targetBatchId = batch.id) => {
    const reqId = ++folderRequestIdRef.current;
    setFolderItems([]);
    setLoadingFolder(true);
    setFolderError(null);
    try {
      const items = await fetchBatchFolderContents(targetBatchId, parentId, 0);
      if (
        reqId !== folderRequestIdRef.current ||
        activeBatchIdRef.current !== targetBatchId
      ) {
        return;
      }
      setFolderItems(Array.isArray(items) ? items : []);
    } catch (err: unknown) {
      if (
        reqId !== folderRequestIdRef.current ||
        activeBatchIdRef.current !== targetBatchId
      ) {
        return;
      }
      setFolderError(
        err instanceof Error ? err.message : 'Unable to load batch folder contents.'
      );
    } finally {
      if (
        reqId === folderRequestIdRef.current &&
        activeBatchIdRef.current === targetBatchId
      ) {
        setLoadingFolder(false);
      }
    }
  };

  const loadLiveSection = async (silent = false, targetBatchId = batch.id) => {
    const reqId = ++liveRequestIdRef.current;
    if (!silent) {
      setLoadingLive(true);
      setLiveError(null);
    }
    try {
      const data = await fetchLiveClasses(targetBatchId);
      if (
        reqId !== liveRequestIdRef.current ||
        activeBatchIdRef.current !== targetBatchId
      ) {
        return;
      }
      setLiveData((prev) => {
        if (
          silent &&
          prev.live.length === 0 &&
          data.live.length > 0 &&
          liveSubTabRef.current === 'upcoming'
        ) {
          setLiveSubTab('live');
        } else if (
          silent &&
          prev.live.length > 0 &&
          data.live.length === 0 &&
          data.completed.length > 0 &&
          liveSubTabRef.current === 'live'
        ) {
          setLiveSubTab('completed');
        }
        return data;
      });
      if (!initialLiveLoadedRef.current) {
        initialLiveLoadedRef.current = true;
        if (data.live.length > 0) {
          setLiveSubTab('live');
        } else if (data.upcoming.length > 0) {
          setLiveSubTab('upcoming');
        } else if (data.completed.length > 0) {
          setLiveSubTab('completed');
        }
      }
    } catch (err: unknown) {
      if (
        reqId !== liveRequestIdRef.current ||
        activeBatchIdRef.current !== targetBatchId
      ) {
        return;
      }
      if (!silent) {
        setLiveError(err instanceof Error ? err.message : 'Unable to load live classes.');
      }
    } finally {
      if (
        !silent &&
        reqId === liveRequestIdRef.current &&
        activeBatchIdRef.current === targetBatchId
      ) {
        setLoadingLive(false);
      }
    }
  };

  useEffect(() => {
    setFolderStack([{ id: '-1', title: batch.title }]);
    setFolderItems([]);
    setActiveTab('content');
    setLiveData({
      live: [],
      upcoming: [],
      completed: [],
      totalPrevious: 0,
    });
    initialLiveLoadedRef.current = false;
    loadFolderLevel('-1', batch.id);
    return () => {
      folderRequestIdRef.current += 1;
      liveRequestIdRef.current += 1;
    };
  }, [batch.id, batch.title]);

  useEffect(() => {
    if (activeTab !== 'live') return;

    loadLiveSection(false);

    // Re-evaluate start/end timestamps locally every second for instant Live <-> Previous transitions
    const tickInterval = window.setInterval(() => {
      const now = Date.now();
      setNowTickMs(now);
      setLiveData((prev) => {
        const next = classifyLiveClasses(prev, now);
        if (
          prev.live.length === 0 &&
          next.live.length > 0 &&
          liveSubTabRef.current === 'upcoming'
        ) {
          setLiveSubTab('live');
        } else if (
          prev.live.length > 0 &&
          next.live.length === 0 &&
          next.completed.length > 0 &&
          liveSubTabRef.current === 'live'
        ) {
          setLiveSubTab('completed');
        }
        if (
          next.live.length === prev.live.length &&
          next.upcoming.length === prev.upcoming.length &&
          next.completed.length === prev.completed.length
        ) {
          return prev;
        }
        return next;
      });
    }, 1000);

    // Silent background check every 15s while user is on the Live Classes tab so if a live class ends early on server, it immediately moves to Previous
    const syncInterval = window.setInterval(() => {
      loadLiveSection(true);
    }, 15000);

    return () => {
      window.clearInterval(tickInterval);
      window.clearInterval(syncInterval);
    };
  }, [activeTab, batch.id]);

  const handleEnterFolder = (item: FolderContentItem) => {
    const nextStack = [...folderStack, { id: item.id, title: item.title }];
    setFolderStack(nextStack);
    loadFolderLevel(item.id);
  };

  const handleBackNavigation = () => {
    if (activeTab === 'content' && folderStack.length > 1) {
      const nextStack = folderStack.slice(0, -1);
      setFolderStack(nextStack);
      loadFolderLevel(nextStack[nextStack.length - 1].id);
      return;
    }
    onBackToBatches();
  };

  const safeFolderItems = Array.isArray(folderItems) ? folderItems : [];
  const foldersList = safeFolderItems.filter((item) => item && item.material_type === 'FOLDER');
  const videosList = safeFolderItems.filter((item) => item && item.material_type === 'VIDEO');
  const pdfsList = safeFolderItems.filter((item) => item && item.material_type === 'PDF');

  const formatUpcomingLabel = (item: FolderContentItem): string => {
    if (item.start_time_ms && item.start_time_ms > nowTickMs) {
      const diffSec = Math.max(0, Math.floor((item.start_time_ms - nowTickMs) / 1000));
      if (diffSec < 3600) {
        const mins = Math.floor(diffSec / 60);
        const secs = diffSec % 60;
        return mins > 0 ? `Starts in ${mins}m ${secs}s` : `Starts in ${secs}s`;
      }
      if (diffSec < 86400) {
        const hrs = Math.floor(diffSec / 3600);
        const mins = Math.floor((diffSec % 3600) / 60);
        return `Starts in ${hrs}h ${mins}m`;
      }
    }
    return item.date_and_time || 'Upcoming';
  };

  const renderVideoCard = (
    item: FolderContentItem,
    liveMode?: 'live' | 'upcoming' | 'completed',
    idx = 0
  ) => {
    const isUpcomingLocked = liveMode === 'upcoming' && !item.stream_url;
    const triggerVideoPlay = () => {
      if (isUpcomingLocked) return;
      onPlayVideo({
        courseId: batch.id,
        videoId: item.id,
        title: item.title,
        streamUrl: item.stream_url,
        qualities: item.qualities,
      });
    };

    const cardKey = `video-${item.id || 'noid'}-${idx}-${item.title}`;

    return (
      <div
        key={cardKey}
        onClick={triggerVideoPlay}
        className={`premium-card group flex flex-col justify-between overflow-hidden rounded-[20px] ${
          isUpcomingLocked ? 'cursor-default' : 'cursor-pointer'
        }`}
      >
        <div>
          <div className="relative overflow-hidden bg-[#09050d]">
            <ResilientThumbnail
              key={`thumb-${cardKey}-${item.thumbnail || 'none'}`}
              src={item.thumbnail}
              alt={item.title}
              variant="video"
              className="aspect-video w-full transition-transform duration-300 group-hover:scale-[1.03]"
            />

            {liveMode === 'live' && (
              <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-600/90 px-2.5 py-0.5 font-mono text-[10px] font-extrabold tracking-wider text-white shadow-sm">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                <span>LIVE</span>
              </span>
            )}

            {liveMode !== 'upcoming' && item.duration && (
              <span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#09050d]/85 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-stone-200 backdrop-blur-xs">
                <Clock className="h-3 w-3 text-purple-400" />
                <span>{item.duration}</span>
              </span>
            )}
          </div>

          <div className="p-4">
            <h3 className="line-clamp-2 font-display text-sm font-bold leading-snug text-white transition-colors group-hover:text-purple-300">
              {item.title}
            </h3>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-white/10 px-4 py-3">
          {isUpcomingLocked ? (
            <div className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3.5 py-2 text-xs font-bold tracking-wide text-amber-200 uppercase whitespace-nowrap shrink-0">
              <Clock className="h-3.5 w-3.5" />
              <span>{formatUpcomingLabel(item)}</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                triggerVideoPlay();
              }}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold tracking-wide text-white uppercase transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 ${
                liveMode === 'live'
                  ? 'bg-gradient-to-r from-red-600 to-rose-500 shadow-sm shadow-red-900/40'
                  : 'bg-gradient-to-r from-purple-600 to-violet-500'
              }`}
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>{liveMode === 'live' ? 'Join Live' : 'Play Video'}</span>
            </button>
          )}

          {(Array.isArray(item.attached_pdfs) ? item.attached_pdfs : []).map((pdf, idx) => (
            <a
              key={`${pdf.url}-${idx}`}
              href={pdf.url}
              target="_blank"
              rel="noopener"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs font-bold text-amber-300 transition-colors hover:border-amber-300/60 hover:bg-amber-400/20 whitespace-nowrap shrink-0"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>
                {(Array.isArray(item.attached_pdfs) ? item.attached_pdfs.length : 0) === 1
                  ? 'PDF'
                  : pdf.label || `PDF ${idx + 1}`}
              </span>
            </a>
          ))}
        </div>
      </div>
    );
  };

  const activeLiveList =
    liveSubTab === 'live'
      ? liveData.live
      : liveSubTab === 'upcoming'
      ? liveData.upcoming
      : liveData.completed;

  const isInsideSubfolder = activeTab === 'content' && folderStack.length > 1;

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      {/* Batch Workspace Header: Back button and Title inline on the same row */}
      <div className="flex flex-col justify-between gap-4 border-b border-purple-500/15 pb-5 lg:flex-row lg:items-center">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={handleBackNavigation}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-stone-300 transition-colors hover:border-purple-400/40 hover:text-white whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{isInsideSubfolder ? 'Back' : 'Back to Batches'}</span>
          </button>

          <h1 className="min-w-0 truncate font-display text-lg font-extrabold tracking-tight text-white sm:text-2xl">
            {isInsideSubfolder ? currentFolder.title : batch.title}
          </h1>
        </div>

        {/* Clean 2-Tab Segmented Switch (Folders & Videos | Live Classes) */}
        <div className="flex items-center gap-1 self-start rounded-xl border border-purple-500/20 bg-[#130a1c] p-1 lg:self-auto">
          <button
            type="button"
            onClick={() => setActiveTab('content')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'content'
                ? 'bg-gradient-to-r from-purple-600 to-violet-500 text-white shadow-sm'
                : 'text-stone-400 hover:text-white'
            }`}
          >
            <Folder className="h-3.5 w-3.5" />
            <span>Folders &amp; Videos</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('live')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'live'
                ? 'bg-gradient-to-r from-purple-600 to-violet-500 text-white shadow-sm'
                : 'text-stone-400 hover:text-white'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            <span>Live Classes</span>
          </button>
        </div>
      </div>

      {/* TAB 1: RECURSIVE FOLDER CONTENT */}
      {activeTab === 'content' && (
        <div className="mt-6 space-y-6">
          {folderError && (
            <div className="flex items-center gap-3 rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-xs text-red-200">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{folderError}</span>
            </div>
          )}

          {loadingFolder ? (
            <div className="flex flex-col items-center justify-center rounded-[20px] border border-purple-500/15 bg-[#130a1c]/80 py-16 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-purple-400" />
              <p className="mt-3 font-display text-sm font-bold tracking-wide text-stone-300">
                Loading...
              </p>
            </div>
          ) : folderItems.length > 0 ? (
            <div className="space-y-8">
              {/* Subject Folders Grid */}
              {foldersList.length > 0 && (
                <section className="space-y-3">
                  <h2 className="font-display text-sm font-bold tracking-wide text-stone-300 uppercase">
                    Folders ({foldersList.length})
                  </h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {foldersList.map((item) => (
                      <button
                        key={`folder-${item.id}`}
                        type="button"
                        onClick={() => handleEnterFolder(item)}
                        className="premium-card group flex w-full items-center justify-between gap-3 rounded-[18px] p-4 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-3.5">
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-purple-400/30 bg-gradient-to-br from-purple-600/30 to-violet-500/20 text-purple-300 transition-colors group-hover:from-purple-600/50 group-hover:text-white">
                            <Folder className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="truncate font-display text-sm font-bold text-white transition-colors group-hover:text-purple-300">
                              {item.title}
                            </h3>
                            <p className="mt-0.5 text-[11px] font-medium text-stone-400">
                              Tap to explore
                            </p>
                          </div>
                        </div>

                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-stone-400 transition-all group-hover:border-purple-400/50 group-hover:bg-purple-500/20 group-hover:text-white">
                          <ArrowUpRight className="h-4 w-4" />
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Video Lectures 4-Column Card Grid */}
              {videosList.length > 0 && (
                <section className="space-y-3">
                  <h2 className="font-display text-sm font-bold tracking-wide text-stone-300 uppercase">
                    Video Lectures ({videosList.length})
                  </h2>
                  <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {videosList.map((item, idx) => renderVideoCard(item, undefined, idx))}
                  </div>
                </section>
              )}

              {/* Standalone PDF Documents Grid */}
              {pdfsList.length > 0 && (
                <section className="space-y-3">
                  <h2 className="font-display text-sm font-bold tracking-wide text-stone-300 uppercase">
                    PDF Notes &amp; Documents ({pdfsList.length})
                  </h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {pdfsList.map((item) => {
                      const safePdfs = Array.isArray(item.attached_pdfs) ? item.attached_pdfs : [];
                      const pdfTarget: AttachedPdf = safePdfs[0] || {
                        label: item.title,
                        url: item.pdf_url || '',
                      };
                      return (
                        <a
                          key={`pdf-${item.id}-${item.title}`}
                          href={pdfTarget.url}
                          target="_blank"
                          rel="noopener"
                          className="premium-card group flex cursor-pointer flex-col justify-between gap-4 rounded-[18px] p-4"
                        >
                          <div className="flex items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-400/10 text-amber-300">
                              <FileText className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                              <h3 className="line-clamp-2 font-display text-sm font-bold text-white group-hover:text-amber-200">
                                {item.title}
                              </h3>
                              <p className="mt-1 text-[11px] text-stone-400">Study Document PDF</p>
                            </div>
                          </div>

                          <div className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2 text-xs font-bold text-amber-300 transition-colors group-hover:bg-amber-400/20 whitespace-nowrap shrink-0">
                            <FileText className="h-3.5 w-3.5" />
                            <span>Open PDF Notes</span>
                          </div>
                        </a>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <div className="rounded-[20px] border border-purple-500/20 bg-[#130a1c]/80 p-12 text-center">
              <Folder className="mx-auto h-9 w-9 text-purple-400/70" />
              <h3 className="mt-3 font-display text-base font-bold text-white">
                No items found
              </h3>
              <p className="mt-1 text-xs text-stone-400">
                This folder does not contain any sub-folders, videos, or PDFs yet.
              </p>
              {folderStack.length > 1 && (
                <button
                  type="button"
                  onClick={handleBackNavigation}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-[#09050d] hover:bg-purple-200"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Go Up One Folder</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: LIVE, UPCOMING & PREVIOUS CLASSES */}
      {activeTab === 'live' && (
        <div className="mt-6 space-y-6">
          <div className="hide-scroll flex items-center gap-1 self-start overflow-x-auto rounded-xl border border-purple-500/20 bg-[#130a1c] p-1 sm:inline-flex">
            <button
              type="button"
              onClick={() => setLiveSubTab('live')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all whitespace-nowrap shrink-0 ${
                liveSubTab === 'live'
                  ? 'bg-gradient-to-r from-purple-600 to-violet-500 text-white'
                  : 'text-stone-400 hover:text-white'
              }`}
            >
              {liveData.live.length > 0 && (
                <span className="h-2 w-2 animate-pulse rounded-full bg-red-400" />
              )}
              <span>Live Now ({liveData.live.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setLiveSubTab('upcoming')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all whitespace-nowrap shrink-0 ${
                liveSubTab === 'upcoming'
                  ? 'bg-gradient-to-r from-purple-600 to-violet-500 text-white'
                  : 'text-stone-400 hover:text-white'
              }`}
            >
              Upcoming ({liveData.upcoming.length})
            </button>
            <button
              type="button"
              onClick={() => setLiveSubTab('completed')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all whitespace-nowrap shrink-0 ${
                liveSubTab === 'completed'
                  ? 'bg-gradient-to-r from-purple-600 to-violet-500 text-white'
                  : 'text-stone-400 hover:text-white'
              }`}
            >
              Previous ({liveData.completed.length})
            </button>
          </div>

          {liveError && (
            <div className="flex items-center gap-3 rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-xs text-red-200">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{liveError}</span>
            </div>
          )}

          {loadingLive ? (
            <div className="flex flex-col items-center justify-center rounded-[20px] border border-purple-500/15 bg-[#130a1c]/80 py-16 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-purple-400" />
              <p className="mt-3 font-display text-sm font-bold tracking-wide text-stone-300">
                Loading...
              </p>
            </div>
          ) : activeLiveList.length > 0 ? (
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {activeLiveList.map((item, idx) => renderVideoCard(item, liveSubTab, idx))}
            </div>
          ) : (
            <div className="rounded-[20px] border border-purple-500/20 bg-[#130a1c]/80 p-12 text-center">
              <Radio className="mx-auto h-9 w-9 text-purple-400/70" />
              <h3 className="mt-3 font-display text-base font-bold text-white">
                No {liveSubTab === 'live' ? 'Live Now' : liveSubTab === 'upcoming' ? 'Upcoming' : 'Previous'} classes found
              </h3>
              <p className="mt-1 text-xs text-stone-400">
                Switch between Live Now, Upcoming, and Previous sub-tabs to view other lectures.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
