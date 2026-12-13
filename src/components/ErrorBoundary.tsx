import React from 'react';
import { Icon } from './Icons.tsx';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'Unexpected workspace error.' };
  }

  override render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; operationType?: string; path?: string };
        if (parsed.error) {
          friendly = `${parsed.error}${parsed.path ? ` (${parsed.operationType} on ${parsed.path})` : ''}`;
        }
      } catch {
        // plain error text
      }
      return (
        <div className="min-h-screen bg-bg text-ink flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-surface border border-line rounded-3xl p-7 shadow-soft text-center">
            <div className="mx-auto w-12 h-12 rounded-2xl grad glow grid place-items-center text-white mb-4">
              <Icon n="sparkle" s={22} />
            </div>
            <h2 className="font-extrabold text-xl">Something went wrong</h2>
            <p className="text-sm text-mute mt-2 leading-relaxed break-words">{friendly}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-6 grad glow text-white font-bold text-sm rounded-xl px-5 py-2.5 transition hover:brightness-110"
            >
              Reload workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
