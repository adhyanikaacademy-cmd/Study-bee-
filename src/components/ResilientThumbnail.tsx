import React, { useEffect, useState } from 'react';
import logoImg from '../logo.jpg';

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
   className = 'aspect-video w-full',
}) => {
  const cleanSrc = typeof src === 'string' ? src.trim() : '';
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(() =>
    cleanSrc ? 'loading' : 'error'
  );
  const [retryCount, setRetryCount] = useState<number>(0);

  useEffect(() => {
    setRetryCount(0);
    setStatus(cleanSrc ? 'loading' : 'error');
  }, [cleanSrc]);

  const isSameOrigin =
    Boolean(cleanSrc) &&
    (cleanSrc.startsWith('/') ||
      (typeof window !== 'undefined' && cleanSrc.startsWith(window.location.origin)));

  const effectiveSrc =
    !cleanSrc
      ? ''
      : retryCount === 0
      ? cleanSrc
      : `${cleanSrc}${cleanSrc.includes('?') ? '&' : '?'}r=${retryCount}`;

  const handleImageError = () => {
    if (retryCount < 2) {
      window.setTimeout(() => {
        setRetryCount((prev) => prev + 1);
      }, retryCount === 0 ? 250 : 600);
    } else {
      setStatus('error');
    }
  };

  return (
    <div
      className={`relative overflow-hidden bg-gradient-to-br from-[#190c26] via-[#11081a] to-[#09050d] ${className}`}
    >
      {/* Subtle fast shimmer while the actual thumbnail is actively loading/retrying */}
      {status === 'loading' && (
        <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-[#231136] via-[#140a1f] to-[#09050d]" />
      )}

      {/* Show Study Bee Logo fallback ONLY when the thumbnail genuinely failed after retries or no URL exists */}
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
          ref={(el) => {
            if (el && el.complete && el.naturalWidth > 0 && status !== 'loaded') {
              setStatus('loaded');
            }
          }}
          src={effectiveSrc}
          alt={alt}
          loading="eager"
          fetchPriority="high"
          decoding="async"
          referrerPolicy={isSameOrigin ? 'strict-origin-when-cross-origin' : 'no-referrer'}
          onLoad={() => setStatus('loaded')}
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
