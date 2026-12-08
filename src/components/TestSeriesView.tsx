import React, { useEffect, useMemo, useState } from 'react';
import {
  ClipboardList,
  ArrowUpRight,
  ArrowLeft,
  Clock,
  CheckCircle2,
  XCircle,
  HelpCircle,
  RefreshCw,
  AlertCircle,
  Play,
  Eye,
} from 'lucide-react';
import {
  BatchItem,
  MockTestDetail,
  MockTestTitle,
  TestSeriesSubject,
  fetchMockTestDetail,
  fetchTestSeriesSubjects,
  fetchTestSeriesTitles,
} from '../services/spidyApi';

interface TestSeriesViewProps {
  batches: BatchItem[];
  initialCourseId?: string;
}

export const TestSeriesView: React.FC<TestSeriesViewProps> = ({
  batches,
  initialCourseId = '',
}) => {
  const [selectedCourseId, setSelectedCourseId] = useState<string>(initialCourseId);

  // Level 1: Subjects / Test Series list
  const [subjects, setSubjects] = useState<TestSeriesSubject[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState<boolean>(false);
  const [subjectsError, setSubjectsError] = useState<string | null>(null);

  // Level 2: Mock Test Titles inside selected Subject
  const [activeSubject, setActiveSubject] = useState<TestSeriesSubject | null>(null);
  const [testTitles, setTestTitles] = useState<MockTestTitle[]>([]);
  const [loadingTitles, setLoadingTitles] = useState<boolean>(false);
  const [titlesError, setTitlesError] = useState<string | null>(null);

  // Level 3: Active Mock Test Detail (Questions & Solutions)
  const [activeTestDetail, setActiveTestDetail] = useState<MockTestDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Interactive Test Engine State
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState<number>(0);
  const [userAnswers, setUserAnswers] = useState<Record<string, string>>({});
  const [markedForReview, setMarkedForReview] = useState<Record<string, boolean>>({});
  const [isSubmitted, setIsSubmitted] = useState<boolean>(false);
  const [solutionsMode, setSolutionsMode] = useState<boolean>(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(3600);

  useEffect(() => {
    if (initialCourseId) {
      setSelectedCourseId(initialCourseId);
    }
  }, [initialCourseId]);

  const loadSubjects = async (courseIdToUse: string) => {
    setLoadingSubjects(true);
    setSubjectsError(null);
    try {
      const list = await fetchTestSeriesSubjects(courseIdToUse || undefined);
      setSubjects(list);
    } catch (err: unknown) {
      setSubjectsError(
        err instanceof Error ? err.message : 'Unable to load test series subjects.'
      );
    } finally {
      setLoadingSubjects(false);
    }
  };

  useEffect(() => {
    setActiveSubject(null);
    setActiveTestDetail(null);
    loadSubjects(selectedCourseId);
  }, [selectedCourseId]);

  const handleSelectSubject = async (subj: TestSeriesSubject) => {
    setActiveSubject(subj);
    setActiveTestDetail(null);
    setLoadingTitles(true);
    setTitlesError(null);
    try {
      const list = await fetchTestSeriesTitles(subj.id, selectedCourseId || undefined);
      setTestTitles(list);
    } catch (err: unknown) {
      setTitlesError(
        err instanceof Error ? err.message : 'Unable to load mock test titles.'
      );
    } finally {
      setLoadingTitles(false);
    }
  };

  const handleOpenMockTest = async (testTitle: MockTestTitle, startInSolutions = false) => {
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const detail = await fetchMockTestDetail(
        testTitle.id,
        activeSubject?.id,
        selectedCourseId || undefined
      );
      setActiveTestDetail(detail);
      setCurrentQuestionIndex(0);
      setUserAnswers({});
      setMarkedForReview({});
      setIsSubmitted(startInSolutions);
      setSolutionsMode(startInSolutions);
      setRemainingSeconds((detail.duration_minutes || 60) * 60);
    } catch (err: unknown) {
      setDetailError(
        err instanceof Error ? err.message : 'Unable to load mock test questions.'
      );
    } finally {
      setLoadingDetail(false);
    }
  };

  // Live countdown timer when taking a test
  useEffect(() => {
    if (!activeTestDetail || isSubmitted || solutionsMode) return;
    const timer = setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setIsSubmitted(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [activeTestDetail, isSubmitted, solutionsMode]);

  const formatTimer = (sec: number) => {
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const secs = sec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  };

  const scoreSummary = useMemo(() => {
    if (!activeTestDetail) {
      return { correct: 0, wrong: 0, unattempted: 0, score: 0, maxScore: 0 };
    }
    let correct = 0;
    let wrong = 0;
    let unattempted = 0;
    let score = 0;
    let maxScore = 0;

    activeTestDetail.questions.forEach((q) => {
      const pos = q.positive_marks ?? 2;
      const neg = q.negative_marks ?? 0.5;
      maxScore += pos;
      const picked = userAnswers[q.id];
      if (!picked) {
        unattempted += 1;
      } else if (picked.toUpperCase() === q.correct_option.toUpperCase()) {
        correct += 1;
        score += pos;
      } else {
        wrong += 1;
        score -= neg;
      }
    });

    return {
      correct,
      wrong,
      unattempted,
      score: Number(score.toFixed(2)),
      maxScore,
    };
  }, [activeTestDetail, userAnswers]);

  // ==========================================================================
  // VIEW 3: ACTIVE CBT MOCK TEST ARENA & SOLUTIONS READER
  // ==========================================================================
  if (activeTestDetail) {
    const questions = activeTestDetail.questions;
    const currentQ = questions[currentQuestionIndex];
    const showAnswerKey = isSubmitted || solutionsMode;

    return (
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {/* Top Arena Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-purple-500/15 pb-5">
          <div>
            <button
              type="button"
              onClick={() => setActiveTestDetail(null)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-stone-300 transition-colors hover:border-purple-400/40 hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Exit to Mock Tests List</span>
            </button>
            <h1 className="mt-2 font-display text-xl font-extrabold text-white">
              {activeTestDetail.title}
            </h1>
            <p className="mt-0.5 text-xs text-stone-400">
              <span>{questions.length} Questions</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{activeTestDetail.total_marks} Marks</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {!showAnswerKey && (
              <div className="inline-flex items-center gap-2 rounded-xl border border-purple-500/25 bg-[#130a1c] px-3.5 py-2 font-mono text-sm font-bold tabular-nums text-white">
                <Clock className="h-4 w-4 text-purple-400" />
                <span>{formatTimer(remainingSeconds)}</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSolutionsMode((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#130a1c] px-3.5 py-2 text-xs font-semibold text-stone-200 transition-colors hover:border-purple-400/50 hover:text-white whitespace-nowrap shrink-0"
            >
              <Eye className="h-3.5 w-3.5 text-purple-300" />
              <span>{showAnswerKey ? 'Practice Mode' : 'Inspect Solutions'}</span>
            </button>

            {!isSubmitted && (
              <button
                type="button"
                onClick={() => setIsSubmitted(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-purple-600 to-violet-500 px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Submit Test</span>
              </button>
            )}
          </div>
        </div>

        {/* Score Result Summary Banner when submitted */}
        {isSubmitted && (
          <div className="mt-6 grid grid-cols-2 gap-4 rounded-[20px] border border-purple-500/25 bg-[#130a1c]/90 p-5 sm:grid-cols-5">
            <div>
              <div className="text-xs text-stone-400">Net Score</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-purple-300">
                {scoreSummary.score} / {scoreSummary.maxScore}
              </div>
            </div>
            <div>
              <div className="text-xs text-stone-400">Correct Answers</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-400">
                {scoreSummary.correct}
              </div>
            </div>
            <div>
              <div className="text-xs text-stone-400">Incorrect Answers</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-red-400">
                {scoreSummary.wrong}
              </div>
            </div>
            <div>
              <div className="text-xs text-stone-400">Unattempted</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-stone-200">
                {scoreSummary.unattempted}
              </div>
            </div>
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => {
                  setUserAnswers({});
                  setIsSubmitted(false);
                  setSolutionsMode(false);
                  setRemainingSeconds((activeTestDetail.duration_minutes || 60) * 60);
                }}
                className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-bold text-white transition-colors hover:border-purple-400/40 hover:bg-white/10 whitespace-nowrap shrink-0"
              >
                Reset &amp; Retake
              </button>
            </div>
          </div>
        )}

        {questions.length > 0 && currentQ ? (
          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left Question Stage (8 cols) */}
            <div className="flex flex-col justify-between rounded-[20px] border border-purple-500/20 bg-[#130a1c]/90 p-6 lg:col-span-8">
              <div>
                <div className="flex items-center justify-between border-b border-white/10 pb-4 text-xs text-stone-400">
                  <span className="font-mono font-bold text-white">
                    Question {currentQ.question_number} of {questions.length}
                  </span>
                  <div className="flex items-center gap-2 font-mono tabular-nums">
                    <span className="text-emerald-400">
                      +{currentQ.positive_marks ?? 2}
                    </span>
                    <span aria-hidden="true">/</span>
                    <span className="text-red-400">
                      -{currentQ.negative_marks ?? 0.5}
                    </span>
                  </div>
                </div>

                {/* Question Prompt */}
                <div className="mt-5 text-base leading-relaxed text-stone-100">
                  {currentQ.question_text}
                </div>

                {/* Options */}
                <div className="mt-6 space-y-3">
                  {currentQ.options.map((opt) => {
                    const picked = userAnswers[currentQ.id] === opt.key;
                    const isCorrectOption =
                      opt.key.toUpperCase() === currentQ.correct_option.toUpperCase();

                    let optionStyle =
                      'border-white/10 bg-[#09050d]/80 text-stone-200 hover:border-purple-400/50 hover:bg-purple-500/10';
                    if (showAnswerKey) {
                      if (isCorrectOption) {
                        optionStyle =
                          'border-emerald-400/60 bg-emerald-500/15 text-emerald-100';
                      } else if (picked && !isCorrectOption) {
                        optionStyle =
                          'border-red-400/60 bg-red-500/15 text-red-100';
                      }
                    } else if (picked) {
                      optionStyle =
                        'border-purple-400 bg-purple-500/20 text-white';
                    }

                    return (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={isSubmitted}
                        onClick={() =>
                          setUserAnswers((prev) => ({
                            ...prev,
                            [currentQ.id]: opt.key,
                          }))
                        }
                        className={`flex w-full items-start justify-between gap-4 rounded-xl border p-4 text-left text-sm transition-colors ${optionStyle}`}
                      >
                        <div className="flex items-start gap-3">
                          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-current/25 font-mono text-xs font-bold">
                            {opt.key}
                          </span>
                          <span className="leading-relaxed">{opt.text}</span>
                        </div>

                        {showAnswerKey && isCorrectOption && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300 whitespace-nowrap shrink-0">
                            <CheckCircle2 className="h-4 w-4" />
                            <span>Correct</span>
                          </span>
                        )}
                        {showAnswerKey && picked && !isCorrectOption && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-300 whitespace-nowrap shrink-0">
                            <XCircle className="h-4 w-4" />
                            <span>Your Choice</span>
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Detailed Solution Box */}
                {showAnswerKey && (
                  <div className="mt-6 rounded-xl border border-purple-500/25 bg-[#09050d]/85 p-4 text-xs leading-relaxed text-stone-300">
                    <div className="font-bold text-purple-300">
                      Correct Answer: Option {currentQ.correct_option}
                    </div>
                    {currentQ.solution_text ? (
                      <p className="mt-1.5 whitespace-pre-line">{currentQ.solution_text}</p>
                    ) : (
                      <p className="mt-1 text-stone-400">
                        Detailed explanation verified against official answer key.
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Bottom Question Navigation Controls */}
              <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
                <div className="flex items-center gap-2">
                  {!isSubmitted && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setUserAnswers((prev) => {
                            const next = { ...prev };
                            delete next[currentQ.id];
                            return next;
                          })
                        }
                        className="rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-stone-300 transition-colors hover:border-purple-400/40 hover:text-white whitespace-nowrap shrink-0"
                      >
                        Clear Response
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMarkedForReview((prev) => ({
                            ...prev,
                            [currentQ.id]: !prev[currentQ.id],
                          }))
                        }
                        className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          markedForReview[currentQ.id]
                            ? 'border-amber-400/50 bg-amber-400/15 text-amber-300'
                            : 'border-white/10 bg-white/5 text-stone-300 hover:border-purple-400/40 hover:text-white'
                        }`}
                      >
                        {markedForReview[currentQ.id] ? 'Unmark Review' : 'Mark for Review'}
                      </button>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={currentQuestionIndex === 0}
                    onClick={() => setCurrentQuestionIndex((i) => Math.max(0, i - 1))}
                    className="rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-stone-200 hover:border-purple-400/40 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={currentQuestionIndex >= questions.length - 1}
                    onClick={() =>
                      setCurrentQuestionIndex((i) => Math.min(questions.length - 1, i + 1))
                    }
                    className="rounded-xl bg-gradient-to-r from-purple-600 to-violet-500 px-4 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    Next Question
                  </button>
                </div>
              </div>
            </div>

            {/* Right Question Palette (4 cols) */}
            <div className="rounded-[20px] border border-purple-500/20 bg-[#130a1c]/90 p-5 lg:col-span-4">
              <h2 className="font-display text-sm font-bold text-white">
                Question Navigator Palette
              </h2>
              <p className="mt-1 text-xs text-stone-400">
                Click any number to jump directly to that question
              </p>

              <div className="mt-4 grid grid-cols-5 gap-2 sm:grid-cols-6">
                {questions.map((q, idx) => {
                  const isCurrent = idx === currentQuestionIndex;
                  const answered = Boolean(userAnswers[q.id]);
                  const reviewed = Boolean(markedForReview[q.id]);

                  let btnClass =
                    'border-white/10 bg-[#09050d] text-stone-300 hover:border-purple-400/40';
                  if (showAnswerKey && answered) {
                    const isRight =
                      userAnswers[q.id]?.toUpperCase() === q.correct_option.toUpperCase();
                    btnClass = isRight
                      ? 'border-emerald-500 bg-emerald-600 text-white'
                      : 'border-red-500 bg-red-600 text-white';
                  } else if (reviewed) {
                    btnClass = 'border-amber-400 bg-amber-500 text-[#09050d]';
                  } else if (answered) {
                    btnClass = 'border-purple-400 bg-purple-600 text-white';
                  }

                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setCurrentQuestionIndex(idx)}
                      className={`flex h-9 items-center justify-center rounded-lg border font-mono text-xs font-bold tabular-nums transition-transform ${btnClass} ${
                        isCurrent ? 'ring-2 ring-white' : ''
                      }`}
                    >
                      {q.question_number}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-6 rounded-[20px] border border-purple-500/20 bg-[#130a1c]/80 p-12 text-center">
            <HelpCircle className="mx-auto h-9 w-9 text-purple-400/70" />
            <h3 className="mt-3 font-display text-base font-bold text-white">
              No question items returned for this test
            </h3>
          </div>
        )}
      </div>
    );
  }

  // ==========================================================================
  // VIEW 1 & 2: SUBJECTS & MOCK TEST TITLES BROWSER
  // ==========================================================================
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-col justify-between gap-4 border-b border-purple-500/15 pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold tracking-wide text-purple-300 uppercase">
            Practice Arena &amp; Full-Length CBT Evaluations
          </p>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-white">
            Test Series &amp; Mock Exams
          </h1>
        </div>

        {/* Batch Course ID Filter Selector */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter test series by batch"
            value={selectedCourseId}
            onChange={(e) => setSelectedCourseId(e.target.value)}
            className="max-w-xs rounded-xl border border-purple-500/20 bg-[#130a1c] px-3 py-2 text-xs font-semibold text-stone-200 focus:border-purple-400 focus:outline-hidden"
          >
            <option value="">All Courses / Global Test Series</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => loadSubjects(selectedCourseId)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/20 bg-[#130a1c] px-3.5 py-2 text-xs font-semibold text-stone-300 transition-colors hover:border-purple-400/50 hover:text-white whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingSubjects ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {(subjectsError || titlesError || detailError) && (
        <div className="mt-6 flex items-center gap-3 rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{subjectsError || titlesError || detailError}</span>
        </div>
      )}

      {activeSubject ? (
        <div className="mt-6 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <button
                type="button"
                onClick={() => setActiveSubject(null)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-stone-300 transition-colors hover:border-purple-400/40 hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Test Series Subjects</span>
              </button>
              <h2 className="mt-2 font-display text-lg font-extrabold text-white">
                {activeSubject.title}
              </h2>
            </div>
          </div>

          {loadingTitles || loadingDetail ? (
            <div className="space-y-3">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-20 animate-pulse rounded-[18px] border border-purple-500/15 bg-[#130a1c]"
                />
              ))}
            </div>
          ) : testTitles.length > 0 ? (
            <div className="space-y-3">
              {testTitles.map((test) => (
                <div
                  key={test.id}
                  className="premium-card flex flex-col justify-between gap-4 rounded-[18px] p-5 sm:flex-row sm:items-center"
                >
                  <div>
                    <h3 className="font-display text-base font-bold text-white">
                      {test.title}
                    </h3>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-stone-400">
                      {test.questions_count !== undefined && (
                        <span className="font-mono tabular-nums text-purple-300">
                          {test.questions_count} Questions
                        </span>
                      )}
                      {test.duration_minutes !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {test.duration_minutes} mins
                          </span>
                        </>
                      )}
                      {test.max_marks !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {test.max_marks} Marks
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleOpenMockTest(test, false)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-purple-600 to-violet-500 px-4 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>Start Mock Test</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenMockTest(test, true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-400/20 whitespace-nowrap shrink-0"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>View Solutions</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-[20px] border border-purple-500/20 bg-[#130a1c]/80 p-12 text-center">
              <ClipboardList className="mx-auto h-9 w-9 text-purple-400/70" />
              <h3 className="mt-3 font-display text-base font-bold text-white">
                No mock tests found in "{activeSubject.title}"
              </h3>
            </div>
          )}
        </div>
      ) : loadingSubjects ? (
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div
              key={n}
              className="h-28 animate-pulse rounded-[18px] border border-purple-500/15 bg-[#130a1c]"
            />
          ))}
        </div>
      ) : subjects.length > 0 ? (
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {subjects.map((subj) => (
            <button
              key={subj.id}
              type="button"
              onClick={() => handleSelectSubject(subj)}
              className="premium-card group flex items-center justify-between gap-4 rounded-[18px] p-5 text-left"
            >
              <div className="min-w-0">
                {subj.total_tests !== undefined && (
                  <p className="font-mono text-[11px] font-semibold tabular-nums text-purple-300">
                    {subj.total_tests} Mock Tests
                  </p>
                )}
                <h2 className="mt-1 truncate font-display text-base font-bold text-white transition-colors group-hover:text-purple-300">
                  {subj.title}
                </h2>
                {subj.description && (
                  <p className="mt-1 line-clamp-1 text-xs text-stone-400">
                    {subj.description}
                  </p>
                )}
              </div>
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-stone-400 transition-all group-hover:border-purple-400/50 group-hover:bg-purple-500/20 group-hover:text-white">
                <ArrowUpRight className="h-4 w-4" />
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-6 rounded-[20px] border border-purple-500/20 bg-[#130a1c]/80 p-12 text-center">
          <ClipboardList className="mx-auto h-9 w-9 text-purple-400/70" />
          <h3 className="mt-3 font-display text-base font-bold text-white">
            No test series subjects available
          </h3>
          <p className="mt-1 text-xs text-stone-400">
            Select a specific Batch from the dropdown above or click Refresh to query test series.
          </p>
        </div>
      )}
    </div>
  );
};
