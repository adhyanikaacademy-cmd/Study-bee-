import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ArrowLeft,
  Download,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import {
  AttachedPdf,
  decorateMediaUrl,
  fetchMediaTicket,
  fetchSecuredPdfBlob,
  getStoredToken,
} from '../services/spidyApi';
import logoImg from '../logo.jpg';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerModalProps {
  pdf: AttachedPdf | null;
  onClose: () => void;
}

interface PdfPageCanvasProps {
  pdfDoc: any;
  pageNumber: number;
  zoom: number;
  containerWidth: number;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  zoom,
  containerWidth,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendering, setRendering] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let renderTask: any = null;

    const renderPage = async () => {
      if (!pdfDoc || !canvasRef.current) return;
      setRendering(true);
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled || !canvasRef.current) return;

        const unscaledViewport = page.getViewport({ scale: 1 });
        const targetBaseWidth = Math.max(280, Math.min(containerWidth - 24, 960));
        const fitScale = targetBaseWidth / unscaledViewport.width;
        const finalScale = fitScale * zoom;
        const viewport = page.getViewport({ scale: finalScale });

        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');
        if (!context) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        context.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({
          canvasContext: context,
          viewport,
        });
        await renderTask.promise;
      } catch {
        // Ignore cancelled render task
      } finally {
        if (!cancelled) setRendering(false);
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      if (renderTask?.cancel) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore cancel errors
        }
      }
    };
  }, [pdfDoc, pageNumber, zoom, containerWidth]);

  return (
    <div
      id={`pdf-page-${pageNumber}`}
      className="relative mx-auto my-3 flex flex-col items-center overflow-hidden rounded-lg border border-white/10 bg-white shadow-2xl"
    >
      {rendering && (
        <div className="flex h-64 w-full items-center justify-center bg-[#121216] text-xs text-stone-300">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#FACC15]" />
          <span>Loading Page {pageNumber}...</span>
        </div>
      )}
      <canvas ref={canvasRef} className="block max-w-full bg-white" />
      <div className="w-full border-t border-white/10 bg-[#121216] px-3 py-1 text-right font-mono text-[11px] text-stone-400">
        Page {pageNumber}
      </div>
    </div>
  );
};

export const PdfViewerModal: React.FC<PdfViewerModalProps> = ({ pdf, onClose }) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [zoom, setZoom] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadProgress, setLoadProgress] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(800);
  const [downloading, setDownloading] = useState<boolean>(false);

  const cleanPdfUrl = pdf ? decorateMediaUrl(pdf.url) : '';

  useEffect(() => {
    const updateWidth = () => {
      if (scrollContainerRef.current) {
        setContainerWidth(scrollContainerRef.current.clientWidth);
      } else {
        setContainerWidth(Math.min(window.innerWidth - 24, 960));
      }
    };
    updateWidth();
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, [pdf]);

  useEffect(() => {
    if (!pdf || !cleanPdfUrl) return;

    let cancelled = false;
    let activeTask: any = null;
    setLoading(true);
    setLoadProgress(0);
    setError(null);
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setZoom(1);

    const loadDocument = async () => {
      try {
        const ticketUrl = await fetchMediaTicket(cleanPdfUrl);
        if (cancelled) return;
        const token = getStoredToken();
        const loadingTask = pdfjsLib.getDocument({
          url: ticketUrl,
          withCredentials: true,
          httpHeaders: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        activeTask = loadingTask;

        loadingTask.onProgress = (progressData: { loaded: number; total: number }) => {
          if (!cancelled && progressData.total > 0) {
            setLoadProgress(
              Math.min(100, Math.round((progressData.loaded / progressData.total) * 100))
            );
          }
        };

        const loadedPdf = await loadingTask.promise;
        if (cancelled) return;
        setPdfDoc(loadedPdf);
        setNumPages(loadedPdf.numPages || 0);
        setLoading(false);
      } catch (err: unknown) {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to open PDF inline. You can download it below.'
        );
        setLoading(false);
      }
    };

    loadDocument();

    return () => {
      cancelled = true;
      if (activeTask?.destroy) {
        try {
          activeTask.destroy();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [pdf, cleanPdfUrl]);

  const handleDownloadPdf = async () => {
    if (!cleanPdfUrl || downloading) return;
    setDownloading(true);
    try {
      const blob = await fetchSecuredPdfBlob(cleanPdfUrl);
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${(pdf?.label || 'study-notes').replace(/[^a-zA-Z0-9._-]+/g, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to download PDF.');
    } finally {
      setDownloading(false);
    }
  };

  const jumpToPage = (target: number) => {
    if (numPages < 1) return;
    const clamped = Math.max(1, Math.min(numPages, target));
    setCurrentPage(clamped);
    const pageEl = document.getElementById(`pdf-page-${clamped}`);
    pageEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (!pdf) return null;

  const pagesArray = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <div
      className="fixed inset-0 z-50 flex h-dvh w-screen flex-col bg-[#08080a]"
      role="dialog"
      aria-modal="true"
      aria-label={pdf.label}
    >
      {/* Full-Screen StudyBee PDF Top Bar */}
      <header className="flex items-center justify-between gap-3 border-b border-white/10 bg-[#0d0d10] px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="Go back"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-white/10 bg-white/5 text-white transition-all hover:border-yellow-400/40 hover:bg-white/15 active:scale-90"
          >
            <ArrowLeft className="h-[18px] w-[18px]" />
          </button>

          <div className="flex h-[30px] w-[30px] shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-yellow-400/20 bg-yellow-400/10">
            <img src={logoImg} alt="Study Bee" className="h-5 w-5 rounded-[4px] object-cover" />
          </div>

          <div className="font-display text-base font-extrabold tracking-[0.03em] text-white whitespace-nowrap shrink-0">
            STUDY <span className="text-[#FACC15]">BEE</span>
          </div>

          <span className="hidden truncate border-l border-white/15 pl-3 text-xs font-semibold text-stone-300 sm:inline">
            {pdf.label || 'Class Notes PDF'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {numPages > 0 && (
            <div className="hidden items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-1.5 py-1 md:flex">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => jumpToPage(currentPage - 1)}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-stone-300 hover:bg-white/10 disabled:opacity-40"
                aria-label="Previous page"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 font-mono text-[11px] font-semibold tabular-nums text-stone-200">
                {currentPage}/{numPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= numPages}
                onClick={() => jumpToPage(currentPage + 1)}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-stone-300 hover:bg-white/10 disabled:opacity-40"
                aria-label="Next page"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {numPages > 0 && (
            <div className="hidden items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-1.5 py-1 sm:flex">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-stone-300 hover:bg-white/10"
                aria-label="Zoom out"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="px-1.5 font-mono text-[11px] font-semibold tabular-nums text-stone-200">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.25, Number((z + 0.25).toFixed(2))))}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-stone-300 hover:bg-white/10"
                aria-label="Zoom in"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadPdf}
            className="inline-flex items-center gap-1.5 rounded-[10px] bg-[#FACC15] px-3.5 py-2 text-xs font-extrabold text-black transition-colors hover:bg-[#EAB308] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{downloading ? 'Saving...' : 'Download'}</span>
          </button>
        </div>
      </header>

      {/* Full-Viewport PDF Canvas Area */}
      <div
        ref={scrollContainerRef}
        className="relative flex-1 overflow-auto bg-[#08080a] p-2 sm:p-4"
      >
        {loading && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-stone-300">
            <div className="h-10 w-10 animate-spin rounded-full border-[3px] border-white/10 border-t-[#FACC15]" />
            <p className="text-xs font-semibold text-stone-300">
              Loading PDF{loadProgress > 0 ? ` (${loadProgress}%)` : '...'}
            </p>
          </div>
        )}

        {error && !loading && (
          <div className="mx-auto my-16 flex max-w-md flex-col items-center justify-center rounded-2xl border border-white/10 bg-[#121216] p-8 text-center">
            <AlertCircle className="h-9 w-9 text-[#FACC15]" />
            <h3 className="mt-3 font-display text-base font-bold text-white">
              Unable to preview inline
            </h3>
            <p className="mt-1 text-xs text-stone-400">{error}</p>
            <button
              type="button"
              disabled={downloading}
              onClick={handleDownloadPdf}
              className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-[#FACC15] px-5 py-2.5 text-xs font-extrabold text-black hover:bg-[#EAB308] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{downloading ? 'Downloading...' : 'Download PDF'}</span>
            </button>
          </div>
        )}

        {!loading && !error && pdfDoc && (
          <div className="mx-auto flex flex-col items-center">
            {pagesArray.map((pageNumber) => (
              <PdfPageCanvas
                key={pageNumber}
                pdfDoc={pdfDoc}
                pageNumber={pageNumber}
                zoom={zoom}
                containerWidth={containerWidth}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
