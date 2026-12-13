import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { authFetch, db, handleFirestoreError, OperationType } from '../lib/firebase.ts';
import { logUsageEvent } from '../lib/usageLogger.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Icon } from '../components/Icons.tsx';
import { MarkdownView } from '../components/MarkdownView.tsx';
import { ErrorBanner, SegmentedTabs } from '../components/ui.tsx';

interface SearchCitation {
  title: string;
  url: string;
}

interface SearchRecord {
  id: string;
  query: string;
  mode: 'quick' | 'research';
  provider: string;
  summary: string;
  citations: SearchCitation[];
}

const SUGGESTIONS = [
  'Best practices for PWA install prompts',
  'Latest AI model benchmarks 2026',
  'How solar panels degrade over 25 years',
];

export const SearchPage: React.FC<{ user: User }> = ({ user }) => {
  const location = useLocation();
  const { routingMode, providerOverrides } = useAppStore();
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<'quick' | 'research'>('research');
  const [busy, setBusy] = useState(false);
  const [activeResult, setActiveResult] = useState<SearchRecord | null>(null);
  const [history, setHistory] = useState<SearchRecord[]>([]);
  const [error, setError] = useState('');
  const seededRef = useRef(false);

  useEffect(() => {
    const sq = query(
      collection(db, 'searches'),
      where('ownerId', '==', user.uid),
      limit(40),
    );
    const unsub = onSnapshot(
      sq,
      (snap) => {
        const rows = snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.createdAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              query: String(data.query || ''),
              mode: (data.mode as 'quick' | 'research') || 'research',
              provider: String(data.provider || 'Google Search Grounding'),
              summary: String(data.summary || ''),
              citations: (data.citations as SearchCitation[]) || [],
              createdMs: ts?.toMillis ? ts.toMillis() : Date.now(),
            };
          })
          .sort((a, b) => b.createdMs - a.createdMs)
          .slice(0, 15)
          .map(({ createdMs: _ts, ...item }) => item);
        setHistory(rows);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'searches'),
    );
    return unsub;
  }, [user.uid]);

  const runSearch = async (searchText?: string) => {
    const queryStr = (searchText ?? q).trim();
    if (!queryStr || busy) return;
    if (searchText) setQ(searchText);
    setBusy(true);
    setError('');
    setActiveResult(null);

    try {
      const res = await authFetch('/api/ai/search', {
        method: 'POST',
        body: JSON.stringify({
          query: queryStr,
          mode,
          overrides: providerOverrides.search || [],
          routingMode,
        }),
      });
      const data = (await res.json()) as {
        summary?: string;
        citations?: SearchCitation[];
        provider?: string;
        model?: string;
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Search failed.');
      }

      const record: SearchRecord = {
        id: `tmp-${Date.now()}`,
        query: queryStr,
        mode,
        provider: data.provider || 'Google Search Grounding',
        summary: data.summary || '',
        citations: (data.citations || []).slice(0, 20),
      };
      setActiveResult(record);

      await addDoc(collection(db, 'searches'), {
        ownerId: user.uid,
        query: record.query.slice(0, 990),
        mode: record.mode,
        provider: record.provider.slice(0, 75),
        summary: record.summary.slice(0, 31000),
        citations: record.citations.slice(0, 20),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await logUsageEvent({
        capability: 'search',
        provider: record.provider,
        model: data.model || 'gemini-4-hydrogen',
        status: 'success',
        latencyMs: data.latencyMs,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const state = location.state as { seedQuery?: string } | null;
    if (state?.seedQuery && !seededRef.current) {
      seededRef.current = true;
      void runSearch(state.seedQuery);
    }
  }, [location.state]);

  return (
    <div className="enter max-w-3xl mx-auto pt-3 md:pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-[28px] md:text-[36px] font-extrabold tracking-tight leading-tight">
          Research with <span className="gtext">sources</span>
        </h2>

        <SegmentedTabs
          value={mode}
          onChange={(m) => setMode(m as 'quick' | 'research')}
          items={[
            { id: 'quick', label: 'Quick answer' },
            { id: 'research', label: 'Deep research' },
          ]}
        />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
        className="mt-6 flex items-center gap-2 field p-2 pl-4 shadow-soft"
      >
        <Icon n="search" s={17} className="text-mute shrink-0" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask a research question…"
          className="flex-1 bg-transparent outline-none text-[15px] text-ink placeholder:text-mute min-w-0"
        />
        <button
          type="submit"
          disabled={!q.trim() || busy}
          className="grad glow text-white rounded-xl px-3.5 sm:px-5 py-2 text-sm font-bold transition enabled:hover:brightness-110 disabled:opacity-40 whitespace-nowrap cursor-pointer"
        >
          {busy ? 'Searching…' : 'Search'}
        </button>
      </form>

      <div className="mt-5">
        <ErrorBanner message={error} onDismiss={() => setError('')} />
      </div>

      <div className="mt-6">
        {!activeResult && !busy && (
          <div className="flex flex-col gap-8">
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void runSearch(s)}
                  className="chip cursor-pointer"
                >
                  {s}
                </button>
              ))}
            </div>

            {history.length > 0 && (
              <div>
                <div className="text-xs font-bold text-mute mb-3">Recent searches</div>
                <div className="divide-y divide-line bg-surface border border-line rounded-2xl shadow-soft overflow-hidden">
                  {history.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-soft/60 transition"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setQ(item.query);
                          setActiveResult(item);
                        }}
                        className="flex-1 text-left min-w-0 cursor-pointer"
                      >
                        <div className="font-semibold text-sm truncate">{item.query}</div>
                        <div className="text-xs text-mute mt-0.5">
                          {item.provider} · {item.citations.length} sources
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label="Delete search"
                        onClick={() =>
                          void deleteDoc(doc(db, 'searches', item.id)).catch((err) =>
                            handleFirestoreError(err, OperationType.DELETE, `searches/${item.id}`),
                          )
                        }
                        className="p-1.5 text-mute hover:text-red-600 cursor-pointer"
                      >
                        <Icon n="trash" s={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {busy && <div className="shimmer h-44 rounded-2xl" />}

        {activeResult && !busy && (
          <div className="enter flex flex-col gap-6">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-mute">
                {activeResult.provider} · {activeResult.citations.length} verified sources
              </div>
              <button
                type="button"
                onClick={() => setActiveResult(null)}
                className="text-xs font-semibold text-brand hover:underline cursor-pointer"
              >
                Back to history
              </button>
            </div>

            <div className="bg-surface border border-line rounded-2xl shadow-soft p-5">
              <MarkdownView content={activeResult.summary} />
            </div>

            {activeResult.citations.length > 0 && (
              <div>
                <div className="font-display text-sm font-bold mb-2">Sources</div>
                <ol className="flex flex-col divide-y divide-line bg-surface border border-line rounded-2xl shadow-soft overflow-hidden">
                  {activeResult.citations.map((c, i) => (
                    <li key={c.url + i} className="px-4 py-3.5 flex items-start gap-4">
                      <span className="text-brand font-bold text-sm w-5 tabular-nums">
                        {i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <a
                          href={c.url.startsWith('http') ? c.url : '#'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-bold text-[14px] hover:text-brand flex items-center gap-1.5"
                        >
                          <span className="truncate">{c.title}</span>
                          <Icon n="external" s={13} className="shrink-0" />
                        </a>
                        <div className="text-[12px] text-mute truncate mt-0.5">{c.url}</div>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
