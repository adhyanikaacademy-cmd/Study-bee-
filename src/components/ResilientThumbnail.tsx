import React, { useEffect, useRef, useState } from 'react';
import logoImg from '../logo.jpg';

const BATCH_THUMB_STORAGE_KEY = 'sb_batch_thumbs_v1';
const MAX_LOCAL_BATCH_THUMBS = 60;
const BATCH_THUMB_TTL_MS = 24 * 60 * 60 * 1000;

interface StoredBatchThumbEntry {
  dataUrl: string;
  ts: number;
}

function readBatchThumbCache(): Record<string, StoredBatchThumbEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(BATCH_THUMB_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, StoredBatchThumbEntry>;
  } catch {
    return {};
  }
}

function getBatchThumbFromLocalStorage(srcKey: string): string | null {
  if (!srcKey || typeof window === 'undefined') return null;
  try {
    const cache = readBatchThumbCache();
    const entry = cache[srcKey];
    if (
      entry &&
      typeof entry.dataUrl === 'string' &&
      entry.dataUrl.startsWith('data:image/') &&
      Date.now() - Number(entry.ts || 0) < BATCH_THUMB_TTL_MS
    ) {
      return entry.dataUrl;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function saveBatchThumbToLocalStorage(srcKey: string, imgEl: HTMLImageElement): void {
  if (!srcKey || typeof window === 'undefined') return;
  try {
    if (!imgEl.complete || imgEl.naturalWidth <= 0 || imgEl.naturalHeight <= 0) return;

    const maxW = 480;
    const scale = imgEl.naturalWidth > maxW ? maxW / imgEl.naturalWidth : 1;
    const targetW = Math.max(1, Math.round(imgEl.naturalWidth * scale));
    const targetH = Math.max(1, Math.round(imgEl.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(imgEl, 0, 0, targetW, targetH);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    if (!dataUrl || !dataUrl.startsWith('data:image/') || dataUrl.length > 180_000) {
      return;
    }

    const cache = readBatchThumbCache();
    cache[srcKey] = { dataUrl, ts: Date.now() };

    // Evict oldest entries to stay bounded inside localStorage limits
    const entries = Object.entries(cache).sort((a, b) => (a[1]?.ts || 0) - (b[1]?.ts || 0));
    while (entries.length > MAX_LOCAL_BATCH_THUMBS) {
      entries.shift();
    }

    let trimmed = Object.fromEntries(entries);
    try {
      localStorage.setItem(BATCH_THUMB_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // If quota is tight, keep only the newest half and retry once
      const half = entries.slice(Math.floor(entries.length / 2));
      trimmed = Object.fromEntries(half);
      try {
        localStorage.setItem(BATCH_THUMB_STORAGE_KEY, JSON.stringify(trimmed));
      } catch {
        // Ignore if storage is disabled/full
      }
    }
  } catch {
    // Ignore canvas CORS or storage errors
  }
}

interface ResilientThumbnailProps {
  src?: string;
  fallbackSrc?: string;
  alt: string;
  variant?: 'batch' | 'video' | 'ebook';
  priority?: boolean;
  className?: string;
}

export const ResilientThumbnail: React.FC<ResilientThumbnailProps> = ({
  src,
  alt,
  variant = 'video',
  className = 'aspect-video w-full',
}) => {
  const cleanSrc = typeof src === 'string' ? src.trim() : '';
  const isBatchThumb = variant === 'batch';

  const initialLocalDataUrl =
    isBatchThumb && cleanSrc ? getBatchThumbFromLocalStorage(cleanSrc) : null;

  const [cachedBatchSrc, setCachedBatchSrc] = useState<string | null>(initialLocalDataUrl);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(() =>
    initialLocalDataUrl ? 'loaded' : cleanSrc ? 'loading' : 'error'
  );
  const [retryCount, setRetryCount] = useState<number>(0);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setRetryCount(0);

    if (isBatchThumb && cleanSrc) {
      const localData = getBatchThumbFromLocalStorage(cleanSrc);
      if (localData) {
        setCachedBatchSrc(localData);
        setStatus('loaded');
        return;
      }
    }

    setCachedBatchSrc(null);
    setStatus(cleanSrc ? 'loading' : 'error');

    return () => {
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [cleanSrc, isBatchThumb]);

  // Batch thumbnails may load instantaneously from localStorage; lecture thumbnails ALWAYS load directly from cleanSrc
  const effectiveSrc = cachedBatchSrc
    ? cachedBatchSrc
    : !cleanSrc
    ? ''
    : retryCount === 0
    ? cleanSrc
    : `${cleanSrc}${cleanSrc.includes('?') ? '&' : '?'}r=${retryCount}`;

  useEffect(() => {
    const el = imgRef.current;
    if (el && effectiveSrc && el.complete && el.naturalWidth > 0) {
      setStatus('loaded');
    }
  }, [effectiveSrc]);

  const isSameOrigin =
    Boolean(cleanSrc) &&
    (cleanSrc.startsWith('/') ||
      (typeof window !== 'undefined' && cleanSrc.startsWith(window.location.origin)));

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    setStatus('loaded');
    if (isBatchThumb && !cachedBatchSrc && cleanSrc) {
      saveBatchThumbToLocalStorage(cleanSrc, e.currentTarget);
    }
  };

  const handleImageError = () => {
    // If a cached localStorage batch thumbnail somehow failed to decode, fall back to network fetch
    if (cachedBatchSrc) {
      setCachedBatchSrc(null);
      setStatus(cleanSrc ? 'loading' : 'error');
      return;
    }
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (retryCount < 2) {
      const nextDelay = retryCount === 0 ? 250 : 600;
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        setRetryCount((prev) => prev + 1);
      }, nextDelay);
    } else {
      setStatus('error');
    }
  };

  return (
    <div
      className={`relative overflow-hidden bg-gradient-to-br from-[#190c26] via-[#11081a] to-[#09050d] ${className}`}
    >
      {/* Subtle shimmer while the actual thumbnail is loading */}
      {status === 'loading' && (
        <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-[#231136] via-[#140a1f] to-[#09050d]" />
      )}

      {/* Show Study Bee Logo ONLY when this card's own thumbnail failed or has no URL */}
      {(!cleanSrc || status === 'error') && (
        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-[#190c26] via-[#11081a] to-[#09050d]">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-amber-400/30 bg-[#1a0f26] p-1.5 shadow-[0_0_24px_rgba(245,158,11,0.25)]">
            <img
              src={logoImg}
              alt="Study Bee"
              className="h-full w-full rounded-xl object-cover"
            />
          </div>
        </div>
      )}

      {effectiveSrc && status !== 'error' && (
        <img
          key={effectiveSrc}
          ref={imgRef}
          src={effectiveSrc}
          alt={alt}
          loading="eager"
          fetchPriority="high"
          decoding="async"
          referrerPolicy={isSameOrigin ? 'strict-origin-when-cross-origin' : 'no-referrer'}
          onLoad={handleImageLoad}
          onError={handleImageError}
          className={`h-full w-full object-cover transition-opacity duration-200 ease-out group-hover:scale-[1.03] ${
            status === 'loaded' ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}

      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#130a1c]/75 via-transparent to-transparent" />
    </div>
  );
};
