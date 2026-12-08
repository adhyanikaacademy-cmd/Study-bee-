import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import Plyr from 'plyr';
import 'plyr/dist/plyr.css';
import { ArrowLeft } from 'lucide-react';
import {
  StreamQuality,
  fetchMediaDetails,
  fetchMediaTicket,
  getStoredToken,
} from '../services/spidyApi';

export interface ActiveVideoLecture {
  courseId: string;
  videoId: string;
  title: string;
  streamUrl?: string;
  qualities?: StreamQuality[];
}

interface VideoPlayerModalProps {
  lecture: ActiveVideoLecture | null;
  onClose: () => void;
}

function extractYouTubeId(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  if (
    !trimmed.includes('youtube.com') &&
    !trimmed.includes('youtu.be') &&
    !trimmed.includes('youtube-nocookie.com')
  ) {
    return null;
  }
  const patterns = [
    /youtube\.com\/live\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const reg of patterns) {
    const match = trimmed.match(reg);
    if (match?.[1]) return match[1];
  }
  return null;
}

export const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({
  lecture,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerHostRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const plyrRef = useRef<Plyr | null>(null);
  const hideHeaderTimerRef = useRef<number | null>(null);
  const hasStartedPlaybackRef = useRef<boolean>(false);

  const [loadingStream, setLoadingStream] = useState(true);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [activeStreamUrl, setActiveStreamUrl] = useState('');
  const [streams, setStreams] = useState<StreamQuality[]>([]);
  const [selectedQualityLabel, setSelectedQualityLabel] = useState<string>('Auto');
  const [hasHlsLevels, setHasHlsLevels] = useState(false);
  const [retrySeed, setRetrySeed] = useState(0);

  // Auto-hide top bar when video is playing
  const [showTopOverlay, setShowTopOverlay] = useState(true);
  const isPlayingRef = useRef(false);

  const scheduleTopOverlayHide = useCallback(() => {
    if (hideHeaderTimerRef.current) {
      window.clearTimeout(hideHeaderTimerRef.current);
      hideHeaderTimerRef.current = null;
    }
    if (isPlayingRef.current) {
      hideHeaderTimerRef.current = window.setTimeout(() => {
        if (isPlayingRef.current) {
          setShowTopOverlay(false);
        }
      }, 2500);
    }
  }, []);

  const revealTopOverlayTemporarily = useCallback(() => {
    setShowTopOverlay(true);
    scheduleTopOverlayHide();
  }, [scheduleTopOverlayHide]);

  const lockScreenToLandscape = useCallback(() => {
    try {
      const orientationApi = (window.screen as any)?.orientation;
      if (orientationApi && typeof orientationApi.lock === 'function') {
        orientationApi.lock('landscape').catch(() => {
          orientationApi.lock('landscape-primary').catch(() => {});
        });
      } else {
        const legacyLock =
          (window.screen as any)?.lockOrientation ||
          (window.screen as any)?.mozLockOrientation ||
          (window.screen as any)?.msLockOrientation;
        if (typeof legacyLock === 'function') {
          legacyLock.call(window.screen, 'landscape');
        }
      }
    } catch {
      // Ignore if device does not support programmatic orientation lock
    }
  }, []);

  const unlockScreenOrientation = useCallback(() => {
    try {
      const orientationApi = (window.screen as any)?.orientation;
      if (orientationApi && typeof orientationApi.unlock === 'function') {
        orientationApi.unlock();
      } else {
        const legacyUnlock =
          (window.screen as any)?.unlockOrientation ||
          (window.screen as any)?.mozUnlockOrientation ||
          (window.screen as any)?.msUnlockOrientation;
        if (typeof legacyUnlock === 'function') {
          legacyUnlock.call(window.screen);
        }
      }
    } catch {
      // Ignore
    }
  }, []);

  const exitNativeFullscreenAndUnlock = useCallback(() => {
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if ((document as any).webkitFullscreenElement) {
        (document as any).webkitExitFullscreen?.();
      }
    } catch {
      // Ignore
    }
    unlockScreenOrientation();
  }, [unlockScreenOrientation]);

  useEffect(() => {
    const onFullscreenChange = () => {
      const fsEl =
        document.fullscreenElement || (document as any).webkitFullscreenElement;
      if (fsEl) {
        lockScreenToLandscape();
      } else {
        unlockScreenOrientation();
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    };
  }, [lockScreenToLandscape, unlockScreenOrientation]);

  const handleCloseModal = useCallback(() => {
    exitNativeFullscreenAndUnlock();
    onClose();
  }, [exitNativeFullscreenAndUnlock, onClose]);

  // Fetch /media details when lecture opens (or start immediately if streamUrl is already known)
  useEffect(() => {
    if (!lecture) return;

    let cancelled = false;
    setTitle(lecture.title || 'Lecture Video');
    setPlayerError(null);
    setLoadingStream(true);
    setHasHlsLevels(false);
    setShowTopOverlay(true);
    isPlayingRef.current = false;
    hasStartedPlaybackRef.current = false;

    const initStreams: StreamQuality[] = Array.isArray(lecture.qualities)
      ? [...lecture.qualities]
      : [];
    const initUrl = lecture.streamUrl || initStreams[0]?.url || '';
    setStreams(initStreams);
    setSelectedQualityLabel(initStreams[0]?.quality || 'Auto');

    if (initUrl) {
      setActiveStreamUrl(initUrl);
    }

    if (lecture.courseId && lecture.videoId) {
      if (!initUrl) {
        setActiveStreamUrl('');
      }
      fetchMediaDetails(lecture.courseId, lecture.videoId)
        .then((media) => {
          if (cancelled) return;
          if (media.title) setTitle(media.title);

          if (Array.isArray(media.streams) && media.streams.length > 0) {
            setStreams(media.streams);
            setSelectedQualityLabel(media.streams[0]?.quality || 'Auto');
          }

          const resolvedUrl = media.stream_url || media.streams?.[0]?.url || initUrl;
          if (resolvedUrl) {
            setActiveStreamUrl((prev) => prev || resolvedUrl);
          } else if (!initUrl) {
            setLoadingStream(false);
            setPlayerError('No video stream URL available.');
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          if (initUrl) {
            setActiveStreamUrl((prev) => prev || initUrl);
          } else {
            setLoadingStream(false);
            setPlayerError(
              err instanceof Error ? err.message : 'Unable to load the video.'
            );
          }
        });
    } else if (!initUrl) {
      setLoadingStream(false);
      setPlayerError('No video URL provided.');
    }

    return () => {
      cancelled = true;
    };
  }, [lecture]);

  const youtubeVideoId = extractYouTubeId(activeStreamUrl);

  // Imperatively manage <video>, Plyr, and hls.js inside playerHostRef so Plyr DOM mutations
  // NEVER collide with React reconciliation (eliminates black screen / NotFoundError crashes)
  useEffect(() => {
    const hostEl = playerHostRef.current;
    if (!hostEl || !activeStreamUrl || youtubeVideoId) {
      if (youtubeVideoId) setLoadingStream(false);
      return;
    }

    let cancelled = false;
    let stallWatchdogTimer: number | null = null;
    hasStartedPlaybackRef.current = false;
    setLoadingStream(true);
    setPlayerError(null);
    setHasHlsLevels(false);

    const cleanupPlayer = () => {
      if (stallWatchdogTimer) {
        window.clearInterval(stallWatchdogTimer);
        stallWatchdogTimer = null;
      }
      if (hideHeaderTimerRef.current) {
        window.clearTimeout(hideHeaderTimerRef.current);
        hideHeaderTimerRef.current = null;
      }
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // Ignore cleanup errors
        }
        hlsRef.current = null;
      }
      if (plyrRef.current) {
        try {
          plyrRef.current.destroy();
        } catch {
          // Ignore cleanup errors
        }
        plyrRef.current = null;
      }
      try {
        hostEl.innerHTML = '';
      } catch {
        // Ignore DOM clear errors
      }
    };

    cleanupPlayer();

    // Create a fresh imperative <video> element owned entirely outside React fibers
    const videoEl = document.createElement('video');
    videoEl.playsInline = true;
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('webkit-playsinline', '');
    videoEl.preload = 'auto';
    videoEl.className = 'h-full w-full bg-black object-contain';
    hostEl.appendChild(videoEl);

    const markPlaybackActive = () => {
      if (cancelled) return;
      hasStartedPlaybackRef.current = true;
      setLoadingStream(false);
    };

    videoEl.addEventListener('loadeddata', markPlaybackActive);
    videoEl.addEventListener('canplay', markPlaybackActive);
    videoEl.addEventListener('playing', markPlaybackActive);
    videoEl.addEventListener('timeupdate', () => {
      if (!cancelled && videoEl.currentTime > 0) {
        hasStartedPlaybackRef.current = true;
        setLoadingStream(false);
      }
    });

    const mountPlyr = (qualityOptions?: number[], onQualityChange?: (q: number) => void) => {
      if (cancelled || !hostEl.contains(videoEl)) return;
      if (plyrRef.current) {
        try {
          plyrRef.current.destroy();
        } catch {
          // Ignore
        }
        plyrRef.current = null;
      }

      const plyrOptions: Plyr.Options = {
        controls: [
          'play-large',
          'play',
          'progress',
          'current-time',
          'duration',
          'settings',
          'pip',
          'airplay',
          'fullscreen',
        ],
        settings: qualityOptions && qualityOptions.length > 1 ? ['quality', 'speed'] : ['speed'],
        speed: { selected: 1, options: [0.5, 0.75, 1, 1.25, 1.5, 2] },
        keyboard: { focused: true, global: true },
        fullscreen: {
          enabled: true,
          fallback: true,
          iosNative: true,
          container: '.studybee-player',
        } as any,
        clickToPlay: true,
        hideControls: true,
        i18n: {
          qualityLabel: { 0: 'Auto' },
        },
      };

      if (qualityOptions && qualityOptions.length > 1 && onQualityChange) {
        plyrOptions.quality = {
          default: 0,
          options: qualityOptions,
          forced: true,
          onChange: onQualityChange,
        };
      }

      const player = new Plyr(videoEl, plyrOptions);
      plyrRef.current = player;

      player.on('canplay', () => {
        if (!cancelled) setLoadingStream(false);
      });
      player.on('playing', () => {
        if (cancelled) return;
        hasStartedPlaybackRef.current = true;
        setLoadingStream(false);
        isPlayingRef.current = true;
        scheduleTopOverlayHide();
      });
      player.on('timeupdate', () => {
        if (cancelled) return;
        setLoadingStream(false);
      });
      player.on('pause', () => {
        if (cancelled) return;
        isPlayingRef.current = false;
        if (hideHeaderTimerRef.current) {
          window.clearTimeout(hideHeaderTimerRef.current);
          hideHeaderTimerRef.current = null;
        }
        setShowTopOverlay(true);
      });
      player.on('enterfullscreen', () => {
        if (!cancelled) {
          lockScreenToLandscape();
        }
      });
      player.on('exitfullscreen', () => {
        if (!cancelled) {
          unlockScreenOrientation();
        }
      });
      player.on('controlshidden', () => {
        if (!cancelled && isPlayingRef.current) {
          setShowTopOverlay(false);
        }
      });
      player.on('controlsshown', () => {
        if (!cancelled) {
          setShowTopOverlay(true);
          scheduleTopOverlayHide();
        }
      });
    };

    const startPlayback = async () => {
      const streamToPlay = await fetchMediaTicket(activeStreamUrl);
      if (cancelled || !streamToPlay) {
        if (!cancelled && !streamToPlay) {
          setLoadingStream(false);
          setPlayerError('Unable to load the video.');
        }
        return;
      }

      const lower = streamToPlay.toLowerCase();
      const isHlsStream =
        lower.includes('.m3u8') || lower.includes('/video/') || lower.includes('playlist');

      if (Hls.isSupported() && isHlsStream) {
        const studentToken = getStoredToken();
        const isSameOrigin = streamToPlay.startsWith(window.location.origin);
        let networkRecoveries = 0;
        let mediaRecoveries = 0;

        const hls = new Hls({
          enableWorker: false,
          lowLatencyMode: false,
          startLevel: -1,
          abrEwmaDefaultEstimate: 600_000,
          abrBandWidthFactor: 0.8,
          abrBandWidthUpFactor: 0.6,
          startFragPrefetch: true,
          liveSyncDurationCount: 3,
          liveMaxLatencyDurationCount: 10,
          liveDurationInfinity: true,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          backBufferLength: 30,
          maxBufferHole: 0.5,
          highBufferWatchdogPeriod: 2,
          nudgeOffset: 0.15,
          nudgeMaxRetry: 12,
          manifestLoadingMaxRetry: 8,
          manifestLoadingRetryDelay: 800,
          levelLoadingMaxRetry: 8,
          levelLoadingRetryDelay: 800,
          fragLoadingMaxRetry: 8,
          fragLoadingRetryDelay: 800,
          xhrSetup: (xhr, url) => {
            if (isSameOrigin || url.startsWith(window.location.origin) || url.startsWith('/')) {
              xhr.withCredentials = true;
              if (studentToken) {
                xhr.setRequestHeader('Authorization', `Bearer ${studentToken}`);
              }
            }
          },
        });

        hlsRef.current = hls;

        hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
          if (cancelled) return;
          const heights = Array.from(
            new Set(
              (data.levels || [])
                .map((l) => l.height || 0)
                .filter((h) => h > 0)
            )
          ).sort((a, b) => b - a);

          const hasLevels = heights.length > 0;
          setHasHlsLevels(hasLevels);

          mountPlyr(
            hasLevels ? [0, ...heights] : undefined,
            hasLevels
              ? (selectedHeight: number) => {
                  if (!hlsRef.current) return;
                  if (selectedHeight === 0) {
                    hlsRef.current.currentLevel = -1;
                  } else {
                    const lvlIdx = data.levels.findIndex((l) => l.height === selectedHeight);
                    if (lvlIdx !== -1) {
                      hlsRef.current.currentLevel = lvlIdx;
                    }
                  }
                }
              : undefined
          );

          hls.attachMedia(videoEl);
        });

        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          if (cancelled) return;
          videoEl.play().catch(() => {});
        });

        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          if (!cancelled) {
            setLoadingStream(false);
            if (videoEl.paused && !hasStartedPlaybackRef.current) {
              videoEl.play().catch(() => {});
            }
          }
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (cancelled) return;

          // Automatically recover from non-fatal buffer stalls on live/recorded streams
          if (!data.fatal) {
            if (
              data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
              data.details === Hls.ErrorDetails.BUFFER_NUDGE_ON_STALL
            ) {
              hls.startLoad();
              if (!videoEl.paused) {
                videoEl.play().catch(() => {});
              }
            }
            return;
          }

          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 8) {
            networkRecoveries += 1;
            window.setTimeout(() => {
              if (!cancelled && hlsRef.current) {
                hlsRef.current.startLoad();
              }
            }, 500);
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 6) {
            mediaRecoveries += 1;
            hls.recoverMediaError();
          } else {
            setLoadingStream(false);
            setPlayerError(`Stream error: ${data.details || 'playback failed'}`);
            hls.destroy();
          }
        });

        // Watchdog to ensure live streams never stay stuck on a micro-gap between HLS segments
        let lastWatchTime = -1;
        let stuckTicks = 0;
        stallWatchdogTimer = window.setInterval(() => {
          if (cancelled || videoEl.paused || !hlsRef.current) {
            stuckTicks = 0;
            return;
          }
          const cur = videoEl.currentTime;
          if (Math.abs(cur - lastWatchTime) < 0.05) {
            stuckTicks += 1;
            if (stuckTicks >= 2) {
              // Check if there is a buffered range slightly ahead of currentTime (segment discontinuity)
              const buf = videoEl.buffered;
              for (let i = 0; i < buf.length; i++) {
                if (buf.start(i) > cur + 0.05 && buf.start(i) - cur < 4.0) {
                  videoEl.currentTime = buf.start(i) + 0.05;
                  break;
                }
              }
              hlsRef.current.startLoad();
              videoEl.play().catch(() => {});
              stuckTicks = 0;
            }
          } else {
            stuckTicks = 0;
            setLoadingStream(false);
          }
          lastWatchTime = cur;
        }, 2500);

        hls.loadSource(streamToPlay);
      } else if (videoEl.canPlayType('application/vnd.apple.mpegurl') || !isHlsStream) {
        mountPlyr();
        videoEl.src = streamToPlay;
        const onReady = () => {
          if (cancelled) return;
          setLoadingStream(false);
          videoEl.play().catch(() => {});
        };
        const onErr = () => {
          if (cancelled) return;
          setLoadingStream(false);
          setPlayerError('Video format not supported or network error.');
        };
        videoEl.addEventListener('canplay', onReady, { once: true });
        videoEl.addEventListener('loadedmetadata', onReady, { once: true });
        videoEl.addEventListener('error', onErr, { once: true });
        videoEl.load();
      } else {
        setLoadingStream(false);
        setPlayerError('HLS playback is not supported in this browser.');
      }
    };

    startPlayback();

    return () => {
      cancelled = true;
      cleanupPlayer();
    };
  }, [
    activeStreamUrl,
    youtubeVideoId,
    retrySeed,
    scheduleTopOverlayHide,
    lockScreenToLandscape,
    unlockScreenOrientation,
  ]);

  if (!lecture) return null;

  return (
    <div
      ref={containerRef}
      onTouchStart={revealTopOverlayTemporarily}
      onMouseMove={revealTopOverlayTemporarily}
      className="studybee-player fixed inset-0 z-50 h-dvh w-screen overflow-hidden bg-black select-none"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* Clean Auto-Hiding Top Bar (No STUDY BEE logo/branding, auto-hides during playback) */}
      <div
        className={`pointer-events-none absolute top-0 right-0 left-0 z-40 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 via-black/40 to-transparent px-4 py-3 transition-opacity duration-300 ${
          showTopOverlay ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div
          className={`flex min-w-0 items-center gap-3 ${
            showTopOverlay ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          <button
            type="button"
            onClick={handleCloseModal}
            aria-label="Go back"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-white/10 bg-black/50 text-white backdrop-blur-md transition-all hover:border-yellow-400/40 hover:bg-white/15 active:scale-90"
          >
            <ArrowLeft className="h-[18px] w-[18px]" />
          </button>

          {title && (
            <span className="truncate text-sm font-bold text-white drop-shadow-sm sm:text-base">
              {title}
            </span>
          )}
        </div>

        {/* Manual quality switch only when multiple discrete MP4/non-HLS streams exist */}
        {!youtubeVideoId && !hasHlsLevels && streams.length > 1 && (
          <div
            className={`flex items-center gap-1 rounded-lg border border-white/10 bg-black/60 p-1 backdrop-blur-md shrink-0 ${
              showTopOverlay ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            {streams.map((stream) => (
              <button
                key={`${stream.quality}-${stream.url}`}
                type="button"
                onClick={() => {
                  setSelectedQualityLabel(stream.quality);
                  setActiveStreamUrl(stream.url);
                }}
                className={`rounded-md px-2 py-1 font-mono text-[11px] font-bold transition-colors whitespace-nowrap shrink-0 ${
                  selectedQualityLabel === stream.quality
                    ? 'bg-[#FACC15] text-black'
                    : 'text-stone-300 hover:text-white'
                }`}
              >
                {stream.quality}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Full-Viewport Video Wrapper */}
      <div className="relative z-10 flex h-full w-full items-center justify-center bg-black">
        {loadingStream && !youtubeVideoId && !playerError && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/60">
            <div className="h-11 w-11 animate-spin rounded-full border-[3px] border-white/10 border-t-[#FACC15]" />
          </div>
        )}

        {playerError && !youtubeVideoId && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black p-6 text-center">
            <div className="text-[40px] leading-none">⚠️</div>
            <div className="mt-3 max-w-md text-sm font-semibold text-red-300">
              {playerError}
            </div>
            <button
              type="button"
              onClick={() => {
                setPlayerError(null);
                setRetrySeed((s) => s + 1);
              }}
              className="mt-4 rounded-full bg-[#FACC15] px-6 py-2.5 text-xs font-extrabold text-black transition-colors hover:bg-[#EAB308]"
            >
              Retry
            </button>
          </div>
        )}

        {youtubeVideoId ? (
          <iframe
            key={`yt-${youtubeVideoId}`}
            src={`https://www.youtube.com/embed/${youtubeVideoId}?autoplay=1&playsinline=1&rel=0&modestbranding=1`}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            className="h-full w-full border-0"
          />
        ) : (
          <div
            ref={playerHostRef}
            className="h-full w-full bg-black"
          />
        )}
      </div>
    </div>
  );
};
