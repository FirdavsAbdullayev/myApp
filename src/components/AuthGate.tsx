import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  logOut,
  registerWithEmail,
  resendVerificationEmail,
  sendResetPassword,
  signInWithEmail,
  signInWithGoogle,
} from '../lib/firebase.ts';
import { Icon } from './Icons.tsx';
import { PWAInstallButton } from './PWAControls.tsx';
import { ErrorBanner } from './ui.tsx';

interface AuthGateProps {
  user: User | null;
}

export const AuthGate: React.FC<AuthGateProps> = ({ user }) => {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  if (user && !user.emailVerified) {
    return (
      <div className="min-h-screen sidebar-shell flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-surface text-ink border border-line rounded-2xl p-8 shadow-soft enter">
          <div className="flex items-center justify-between gap-3 mb-6">
            <div className="flex items-center gap-3">
              <div className="grad glow w-10 h-10 rounded-xl grid place-items-center text-white">
                <Icon n="sparkle" s={20} />
              </div>
              <div>
                <div className="font-display font-extrabold text-lg">Firdavs AI</div>
                <div className="text-xs text-mute">Verify your email</div>
              </div>
            </div>
            <PWAInstallButton variant="pill" />
          </div>

          <h2 className="font-display font-extrabold text-2xl tracking-tight">Check your inbox</h2>
          <p className="text-sm text-mute mt-2 leading-relaxed">
            We sent a verification link to <strong className="text-ink">{user.email}</strong>. Click the link and then reload to unlock your workspace.
          </p>

          {notice && <p className="mt-4 text-sm font-semibold text-brand">{notice}</p>}
          <div className="mt-4">
            <ErrorBanner message={error} onDismiss={() => setError('')} />
          </div>

          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="grad glow text-white font-bold text-sm rounded-xl py-2.5 transition hover:brightness-110 cursor-pointer"
            >
              I verified my email
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await resendVerificationEmail(user);
                  setNotice('Verification email sent again.');
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'Failed to send email.');
                } finally {
                  setBusy(false);
                }
              }}
              className="chip py-2.5 text-center cursor-pointer"
            >
              Resend verification email
            </button>
            <button
              type="button"
              onClick={() => void logOut()}
              className="text-xs font-semibold text-mute hover:text-ink mt-2 cursor-pointer"
            >
              Sign out and use another account
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleGoogle = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await signInWithGoogle();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Google sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (mode === 'login') {
        await signInWithEmail(email.trim(), password);
      } else if (mode === 'register') {
        await registerWithEmail(email.trim(), password, name);
        setNotice('Account created. Please verify your email before continuing.');
      } else {
        await sendResetPassword(email.trim());
        setNotice('Password reset instructions sent to your email.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen sidebar-shell flex items-center justify-center p-4 md:p-8">
      <div className="w-full max-w-md bg-surface text-ink border border-line rounded-2xl p-6 sm:p-7 md:p-8 shadow-soft enter">
        <div className="flex items-center justify-between gap-3 mb-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="grad glow w-10 h-10 rounded-xl grid place-items-center text-white shrink-0">
              <Icon n="sparkle" s={20} />
            </div>
            <div className="min-w-0">
              <div className="font-display font-extrabold text-[17px] leading-tight">Firdavs AI</div>
              <div className="text-[12px] text-mute truncate">Personal AI workspace</div>
            </div>
          </div>
          <PWAInstallButton variant="pill" />
        </div>

        <h1 className="font-display text-[26px] font-extrabold tracking-tight leading-tight">
          {mode === 'login' ? (
            <>
              Welcome back to <span className="gtext">Firdavs AI</span>
            </>
          ) : mode === 'register' ? (
            <>
              Create your <span className="gtext">workspace</span>
            </>
          ) : (
            'Reset your password'
          )}
        </h1>
        <p className="text-sm text-mute mt-2">
          Sign in to sync conversations, studio creations, and provider settings.
        </p>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleGoogle()}
          className="mt-6 w-full grad glow text-white font-bold text-sm rounded-xl py-3 px-4 flex items-center justify-center gap-2.5 transition hover:brightness-110 active:scale-[.99] disabled:opacity-50 cursor-pointer"
        >
          <Icon n="sparkle" s={16} />
          Continue with Google
        </button>

        <div className="my-5 flex items-center gap-3 text-xs text-mute">
          <div className="h-px flex-1 bg-line" />
          <span>or</span>
          <div className="h-px flex-1 bg-line" />
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5">
          {mode === 'register' && (
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Display name"
              className="field h-11 px-4 text-sm text-ink placeholder:text-mute"
            />
          )}
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            className="field h-11 px-4 text-sm text-ink placeholder:text-mute"
          />
          {mode !== 'reset' && (
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className="field h-11 px-4 text-sm text-ink placeholder:text-mute"
            />
          )}

          <ErrorBanner message={error} onDismiss={() => setError('')} />
          {notice && <p className="text-xs font-semibold text-brand">{notice}</p>}

          <button
            type="submit"
            disabled={busy}
            className="mt-1 w-full rounded-xl border border-line bg-soft text-brand font-bold text-sm py-2.5 hover:brightness-95 transition disabled:opacity-50 cursor-pointer"
          >
            {busy
              ? 'Please wait…'
              : mode === 'login'
                ? 'Sign in with email'
                : mode === 'register'
                  ? 'Create account'
                  : 'Send reset link'}
          </button>
        </form>

        <div className="mt-5 flex items-center justify-between text-xs font-semibold text-mute">
          {mode === 'login' ? (
            <>
              <button type="button" onClick={() => setMode('register')} className="hover:text-brand cursor-pointer">
                Create account
              </button>
              <button type="button" onClick={() => setMode('reset')} className="hover:text-brand cursor-pointer">
                Forgot password?
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setMode('login')} className="hover:text-brand cursor-pointer">
              Back to sign in
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
