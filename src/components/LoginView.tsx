import React, { useState } from 'react';
import {
  Lock,
  Phone,
  Eye,
  EyeOff,
  Loader2,
  AlertCircle,
  X,
} from 'lucide-react';
import {
  SpidyApiError,
  StudentUser,
  loginStudent,
} from '../services/spidyApi';
import logoImg from '../logo.jpg';

interface LoginViewProps {
  onLoginSuccess: (user: StudentUser, token: string) => void;
  onClose?: () => void;
  pendingBatchTitle?: string;
}

const VIDYAGRAM_AUTH_URL = 'https://www.vidyagram.online/#login';

export const LoginView: React.FC<LoginViewProps> = ({
  onLoginSuccess,
  onClose,
}) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setErrorMsg('Please enter your mobile number and password.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      const result = await loginStudent(identifier, password);
      onLoginSuccess(result.user, result.token);
    } catch (err: unknown) {
      if (err instanceof SpidyApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to sign in. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#060309]/85 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label="Welcome Back Sign In"
    >
      <div className="relative w-full max-w-sm overflow-hidden rounded-3xl border border-purple-500/25 bg-[#130a1c]/95 p-7 shadow-[0_24px_60px_-15px_rgba(168,85,247,0.4)]">
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 right-4 rounded-full p-1.5 text-stone-500 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Close sign in"
          >
            <X className="h-5 w-5" />
          </button>
        )}

        {/* Study Bee Logo Emblem + WELCOME BACK Heading */}
        <div className="mb-7 text-center">
          <div className="mx-auto mb-4 h-14 w-14 overflow-hidden rounded-2xl border-2 border-purple-500/30 shadow-[0_0_20px_rgba(245,158,11,0.35)]">
            <img
              src={logoImg}
              alt="Study Bee"
              className="h-full w-full object-cover"
            />
          </div>

          <h1 className="font-display text-2xl font-black tracking-tight text-white uppercase drop-shadow-[0_0_8px_rgba(255,255,255,0.28)]">
            WELCOME BACK
          </h1>
          <p className="mt-1 text-xs font-medium text-stone-400">
            Login to unlock premium batches
          </p>
        </div>

        {errorMsg && (
          <div className="mb-4 rounded-xl border border-red-500/30 bg-red-950/60 p-3 text-xs text-red-200">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <p className="font-medium leading-relaxed">{errorMsg}</p>
            </div>
          </div>
        )}

        <form onSubmit={handleCredentialsSubmit} className="space-y-3.5">
          <div className="relative">
            <Phone className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-purple-400" />
            <input
              id="student-identifier"
              type="text"
              inputMode="tel"
              required
              autoFocus
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="Enter 10-digit number"
              aria-label="Mobile Number"
              className="w-full rounded-xl border border-purple-500/35 bg-black/45 py-3 pr-4 pl-10 text-sm text-white placeholder:text-stone-500 transition-colors focus:border-purple-400 focus:outline-hidden"
            />
          </div>

          <div className="relative">
            <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-purple-400" />
            <input
              id="student-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password"
              aria-label="Password"
              className="w-full rounded-xl border border-white/15 bg-black/45 py-3 pr-10 pl-10 text-sm text-white placeholder:text-stone-500 transition-colors focus:border-purple-400 focus:outline-hidden"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute top-1/2 right-3 -translate-y-1/2 text-stone-400 hover:text-white"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 to-violet-500 px-5 py-3 text-sm font-extrabold text-white shadow-[0_0_24px_rgba(168,85,247,0.45)] transition-opacity hover:opacity-90 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Signing in...</span>
              </>
            ) : (
              <span>Sign In</span>
            )}
          </button>

          {/* Forgot Password & Create Account links redirecting to Vidyagram Login */}
          <div className="flex items-center justify-between pt-2 text-xs font-semibold">
            <a
              href={VIDYAGRAM_AUTH_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-stone-400 transition-colors hover:text-purple-300 hover:underline underline-offset-4"
            >
              Forgot Password?
            </a>
            <a
              href={VIDYAGRAM_AUTH_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-purple-400 transition-colors hover:text-purple-300 hover:underline underline-offset-4"
            >
              Create Account
            </a>
          </div>
        </form>
      </div>
    </div>
  );
};
