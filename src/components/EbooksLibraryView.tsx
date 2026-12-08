import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, FileText, Search, RefreshCw, AlertCircle } from 'lucide-react';
import { AttachedPdf, EbookItem, fetchEbooksLibrary } from '../services/spidyApi';
import { ResilientThumbnail } from './ResilientThumbnail';

interface EbooksLibraryViewProps {
  onOpenPdf: (pdf: AttachedPdf) => void;
}

export const EbooksLibraryView: React.FC<EbooksLibraryViewProps> = ({ onOpenPdf }) => {
  const [ebooks, setEbooks] = useState<EbookItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const loadEbooks = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchEbooksLibrary();
      setEbooks(list);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load E-Books Library.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadEbooks();
  }, []);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    ebooks.forEach((b) => {
      if (b.category) set.add(b.category);
    });
    return Array.from(set);
  }, [ebooks]);

  const filteredBooks = useMemo(() => {
    return ebooks.filter((b) => {
      const matchesCat = selectedCategory === 'All' || b.category === selectedCategory;
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        b.title.toLowerCase().includes(q) ||
        b.category.toLowerCase().includes(q);
      return matchesCat && matchesSearch;
    });
  }, [ebooks, selectedCategory, searchQuery]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-col justify-between gap-4 border-b border-purple-500/15 pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold tracking-wide text-purple-300 uppercase">
            Digital Publications &amp; Subject Compendiums
          </p>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-white">
            E-Books &amp; Study Notes Library
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-stone-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search books by title or subject..."
              className="w-full rounded-xl border border-purple-500/20 bg-[#130a1c] py-2 pr-3 pl-9 text-xs text-white placeholder:text-stone-500 focus:border-purple-400 focus:outline-hidden"
            />
          </div>
          <button
            type="button"
            onClick={loadEbooks}
            className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#130a1c] px-3.5 py-2 text-xs font-semibold text-stone-300 transition-colors hover:border-purple-400/50 hover:text-white whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Category Filter Bar */}
      {categories.length > 1 && (
        <div className="hide-scroll mt-6 flex items-center gap-1.5 overflow-x-auto">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`rounded-xl border px-3.5 py-1.5 text-xs font-bold transition-all whitespace-nowrap shrink-0 ${
                selectedCategory === cat
                  ? 'border-purple-500/50 bg-gradient-to-r from-purple-600 to-violet-500 text-white shadow-sm'
                  : 'border-purple-500/15 bg-[#130a1c] text-stone-400 hover:border-purple-400/40 hover:text-white'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="mt-6 flex items-center gap-3 rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-64 animate-pulse rounded-[20px] border border-purple-500/15 bg-[#130a1c]"
            />
          ))}
        </div>
      ) : filteredBooks.length > 0 ? (
        <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {filteredBooks.map((book) => (
            <div
              key={book.id}
              onClick={() =>
                onOpenPdf({
                  label: book.title,
                  url: book.pdf_url,
                })
              }
              className="premium-card group flex cursor-pointer flex-col justify-between overflow-hidden rounded-[20px]"
            >
              <div>
                <ResilientThumbnail
                  src={book.thumbnail}
                  alt={book.title}
                  variant="ebook"
                  className="aspect-[4/3] w-full"
                />
                <div className="p-4">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-purple-300">
                    <span>{book.category}</span>
                    {book.pages && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-stone-400">
                          {book.pages} pp
                        </span>
                      </>
                    )}
                    {book.file_size && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-stone-400">
                          {book.file_size}
                        </span>
                      </>
                    )}
                  </div>
                  <h2 className="mt-1.5 line-clamp-2 font-display text-sm font-bold text-white transition-colors group-hover:text-purple-300">
                    {book.title}
                  </h2>
                </div>
              </div>

              <div className="border-t border-white/10 px-4 py-3">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenPdf({
                      label: book.title,
                      url: book.pdf_url,
                    });
                  }}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 to-violet-500 px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Read PDF Online</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-6 rounded-[20px] border border-purple-500/20 bg-[#130a1c]/80 p-12 text-center">
          <BookOpen className="mx-auto h-9 w-9 text-purple-400/70" />
          <h3 className="mt-3 font-display text-base font-bold text-white">
            No e-books found
          </h3>
          <p className="mt-1 text-xs text-stone-400">
            Try clearing your search filter or selecting a different subject category.
          </p>
        </div>
      )}
    </div>
  );
};
