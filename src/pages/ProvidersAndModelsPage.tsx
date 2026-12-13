import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { authFetch, db, handleFirestoreError, OperationType } from '../lib/firebase.ts';
import {
  CAPABILITY_LABELS,
  MODEL_CATALOG,
  type Capability,
  type ModelCatalogItem,
  type ProviderHealthStatus,
  type ProviderRuntimeState,
} from '../shared/catalog.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Icon } from '../components/Icons.tsx';
import { Toggle } from '../components/Toggle.tsx';
import { Button, ErrorBanner, SegmentedTabs } from '../components/ui.tsx';

type HubTab = 'providers' | 'models' | 'usage';

const CAPABILITIES: Capability[] = ['chat', 'image', 'video', 'coding', 'search', 'audio'];
const MODEL_FILTERS = ['All', 'Favorites', 'Chat', 'Image', 'Video', 'Coding', 'Search', 'Audio'] as const;

interface UsageEventRow {
  id: string;
  capability: string;
  provider: string;
  model: string;
  status: 'success' | 'error' | 'fallback';
  tokensInput: number;
  tokensOutput: number;
  latencyMs: number;
  estimatedCostUsd: number;
  createdMs: number;
}

function statusTone(status: ProviderHealthStatus): string {
  if (status === 'Verified') return 'text-emerald-600 dark:text-emerald-400';
  if (status === 'Configured') return 'text-brand';
  if (status === 'Cooldown' || status === 'Quota low') return 'text-amber-600 dark:text-amber-400';
  if (status === 'Invalid key') return 'text-red-600 dark:text-red-400';
  return 'text-mute';
}

export const ProvidersAndModelsPage: React.FC<{ user: User }> = ({ user }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const activeTab: HubTab =
    rawTab === 'models' || rawTab === 'usage' ? rawTab : 'providers';

  const {
    providerOverrides,
    setCapabilityOverrides,
    favoriteModels,
    setFavoriteModels,
    setModel,
    pushToast,
  } = useAppStore();

  // Providers state
  const [activeCap, setActiveCap] = useState<Capability>('chat');
  const [runtimeMap, setRuntimeMap] = useState<Partial<Record<Capability, ProviderRuntimeState[]>>>({});
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [editingKeyId, setEditingKeyId] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState('');

  // Models state
  const [modelFilter, setModelFilter] = useState<(typeof MODEL_FILTERS)[number]>('All');

  // Usage state
  const [range, setRange] = useState<'7d' | '30d'>('7d');
  const [events, setEvents] = useState<UsageEventRow[]>([]);
  const [loadingUsage, setLoadingUsage] = useState(true);

  // Sync provider settings from Firestore
  useEffect(() => {
    const q = query(collection(db, 'providerSettings'), where('ownerId', '==', user.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        for (const d of snap.docs) {
          const cap = d.data().capability as Capability;
          const items = d.data().items as Array<{
            id: string;
            enabled?: boolean;
            priority?: number;
            model?: string;
          }>;
          if (CAPABILITIES.includes(cap) && Array.isArray(items)) {
            setCapabilityOverrides(cap, items);
          }
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'providerSettings'),
    );
    return unsub;
  }, [setCapabilityOverrides, user.uid]);

  const fetchRuntimeStatus = async () => {
    setLoadingProviders(true);
    try {
      const res = await authFetch('/api/providers/status', {
        method: 'POST',
        body: JSON.stringify({ overrides: providerOverrides }),
      });
      if (!res.ok) throw new Error('Failed to load provider status.');
      const data = (await res.json()) as {
        providers: Record<Capability, ProviderRuntimeState[]>;
      };
      setRuntimeMap(data.providers);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load providers.');
    } finally {
      setLoadingProviders(false);
    }
  };

  useEffect(() => {
    void fetchRuntimeStatus();
  }, [providerOverrides]);

  // Usage events listener
  useEffect(() => {
    const q = query(
      collection(db, 'usageEvents'),
      where('ownerId', '==', user.uid),
      limit(250),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs
          .map((d) => {
            const ts = d.data().createdAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              capability: String(d.data().capability || 'chat'),
              provider: String(d.data().provider || 'Google Gemini'),
              model: String(d.data().model || ''),
              status: (d.data().status as UsageEventRow['status']) || 'success',
              tokensInput: Number(d.data().tokensInput || 0),
              tokensOutput: Number(d.data().tokensOutput || 0),
              latencyMs: Number(d.data().latencyMs || 0),
              estimatedCostUsd: Number(d.data().estimatedCostUsd || 0),
              createdMs: ts?.toMillis ? ts.toMillis() : Date.now(),
            };
          })
          .sort((a, b) => b.createdMs - a.createdMs);
        setEvents(rows);
        setLoadingUsage(false);
      },
      (err) => {
        setLoadingUsage(false);
        handleFirestoreError(err, OperationType.LIST, 'usageEvents');
      },
    );
    return unsub;
  }, [user.uid]);

  const list = runtimeMap[activeCap] || [];

  const updateLocalList = (nextList: ProviderRuntimeState[]) => {
    const normalized = nextList.map((p, idx) => ({ ...p, priority: idx + 1 }));
    setRuntimeMap((prev) => ({ ...prev, [activeCap]: normalized }));
    setCapabilityOverrides(
      activeCap,
      normalized.map((p) => ({
        id: p.id,
        enabled: p.enabled,
        priority: p.priority,
        model: p.model,
      })),
    );
  };

  const move = (idx: number, delta: number) => {
    const target = idx + delta;
    if (target < 0 || target >= list.length) return;
    const copy = [...list];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    updateLocalList(copy);
  };

  const savePriority = async () => {
    setErrorMsg('');
    try {
      const docId = `${user.uid}_${activeCap}`;
      await setDoc(doc(db, 'providerSettings', docId), {
        ownerId: user.uid,
        capability: activeCap,
        items: list.map((p, idx) => ({
          id: p.id,
          enabled: p.enabled,
          priority: idx + 1,
          model: p.model,
        })),
        updatedAt: serverTimestamp(),
      });
      pushToast('Routing priority saved', CAPABILITY_LABELS[activeCap], 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `providerSettings/${user.uid}_${activeCap}`);
    }
  };

  const saveExternalKey = async (providerId: string) => {
    if (!keyInput.trim()) return;
    setErrorMsg('');
    try {
      const res = await authFetch('/api/providers/key', {
        method: 'POST',
        body: JSON.stringify({ providerId, apiKey: keyInput.trim() }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to save key.');
      setEditingKeyId(null);
      setKeyInput('');
      pushToast('Key stored encrypted', 'Click Verify to test live connectivity.', 'success');
      await fetchRuntimeStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save key.');
    }
  };

  const removeExternalKey = async (providerId: string) => {
    setErrorMsg('');
    try {
      await authFetch(`/api/providers/key/${providerId}`, { method: 'DELETE' });
      pushToast('API key removed', undefined, 'info');
      await fetchRuntimeStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove key.');
    }
  };

  const verifyProvider = async (providerId: string, providerName: string) => {
    setVerifyingId(providerId);
    setErrorMsg('');
    try {
      const res = await authFetch(`/api/providers/verify/${providerId}`, { method: 'POST' });
      const data = (await res.json()) as { ok?: boolean; detail?: string; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Verification failed.');
      }
      pushToast(`${providerName} verified`, data.detail || 'Live API connection succeeded.', 'success');
      await fetchRuntimeStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed.';
      setErrorMsg(msg);
      pushToast(`${providerName} verification failed`, msg, 'error');
      await fetchRuntimeStatus();
    } finally {
      setVerifyingId(null);
    }
  };

  const toggleFavModel = async (name: string) => {
    const next = favoriteModels.includes(name)
      ? favoriteModels.filter((x) => x !== name)
      : [...favoriteModels, name].slice(0, 30);
    setFavoriteModels(next);
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        favoriteModels: next,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
    }
  };

  const openModelWorkspace = (m: ModelCatalogItem) => {
    if (m.capability === 'chat') {
      setModel(m.name);
      navigate('/chat?new=1');
    } else if (m.capability === 'image' || m.capability === 'video' || m.capability === 'audio') {
      navigate(`/studio?tab=${m.capability}`);
    } else {
      navigate(`/${m.capability}`);
    }
  };

  const filteredModels = MODEL_CATALOG.filter((m) => {
    if (modelFilter === 'All') return true;
    if (modelFilter === 'Favorites') return favoriteModels.includes(m.name);
    return m.type === modelFilter;
  });

  const { filtered, dailyBuckets, providerStats, totalTokens, totalSpend, avgLatency } =
    useMemo(() => {
      const days = range === '7d' ? 7 : 30;
      const cutoff = Date.now() - days * 86400 * 1000;
      const scoped = events.filter((e) => e.createdMs >= cutoff);

      const buckets = new Array(days).fill(0) as number[];
      const now = Date.now();
      for (const ev of scoped) {
        const daysAgo = Math.min(days - 1, Math.max(0, Math.floor((now - ev.createdMs) / 86400_000)));
        buckets[days - 1 - daysAgo] += 1;
      }

      const byProvider = new Map<string, { total: number; ok: number }>();
      let tokens = 0;
      let spend = 0;
      let latSum = 0;
      let latCount = 0;

      for (const ev of scoped) {
        tokens += ev.tokensInput + ev.tokensOutput;
        spend += ev.estimatedCostUsd;
        if (ev.latencyMs > 0) {
          latSum += ev.latencyMs;
          latCount += 1;
        }
        const cur = byProvider.get(ev.provider) || { total: 0, ok: 0 };
        cur.total += 1;
        if (ev.status !== 'error') cur.ok += 1;
        byProvider.set(ev.provider, cur);
      }

      const pStats = Array.from(byProvider.entries()).map(([name, st]) => ({
        name,
        rate: st.total > 0 ? Math.round((st.ok / st.total) * 100) : 100,
        count: st.total,
      }));

      return {
        filtered: scoped,
        dailyBuckets: buckets,
        providerStats: pStats,
        totalTokens: tokens,
        totalSpend: spend,
        avgLatency: latCount > 0 ? Math.round(latSum / latCount) : 0,
      };
    }, [events, range]);

  const maxBucket = Math.max(1, ...dailyBuckets);
  const kpis = [
    ['Requests', filtered.length.toLocaleString()],
    ['Tokens used', totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}K` : String(totalTokens)],
    ['Est. spend', `$${totalSpend.toFixed(2)}`],
    ['Avg latency', avgLatency > 0 ? `${avgLatency} ms` : '—'],
  ];

  return (
    <div className="enter max-w-5xl mx-auto flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={activeTab}
          onChange={(next) => setSearchParams({ tab: next })}
          items={[
            { id: 'providers', label: 'Providers & Keys', icon: 'plug' },
            { id: 'models', label: 'Models Catalog', icon: 'layers' },
            { id: 'usage', label: 'Usage & Quotas', icon: 'chart' },
          ]}
        />
      </div>

      {activeTab === 'providers' && (
        <div className="flex flex-col gap-5">
          <p className="text-mute text-sm leading-relaxed max-w-2xl">
            Providers execute in priority order with automatic failover. Keys are encrypted server-side in AES-256-GCM and can be verified live before use.
          </p>

          <div className="flex flex-wrap gap-2">
            {CAPABILITIES.map((cap) => (
              <button
                key={cap}
                type="button"
                aria-pressed={activeCap === cap}
                onClick={() => {
                  setActiveCap(cap);
                  setEditingKeyId(null);
                }}
                className="chip cursor-pointer"
              >
                {CAPABILITY_LABELS[cap]}
              </button>
            ))}
          </div>

          <ErrorBanner message={errorMsg} onDismiss={() => setErrorMsg('')} />

          {loadingProviders && list.length === 0 ? (
            <div className="shimmer h-64 rounded-2xl" />
          ) : (
            <div className="flex flex-col divide-y divide-line rounded-2xl bg-surface border border-line shadow-soft overflow-hidden">
              {list.map((p, i) => (
                <div key={p.id} className="p-5 flex flex-col gap-3.5">
                  <div className="grid lg:grid-cols-[minmax(0,1fr)_175px_155px_120px] gap-4 items-center">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-xs font-mono text-mute tabular-nums">#{i + 1}</span>
                        <span className="font-display font-bold">{p.name}</span>
                        <span className={`text-xs font-semibold ${statusTone(p.status)}`}>
                          · {p.status}
                        </span>
                      </div>
                      <div className="text-xs text-mute font-mono mt-1 truncate">
                        {p.isBuiltInGemini
                          ? 'Managed server-side secret'
                          : p.hasKey
                            ? p.keyHint
                            : 'No external key configured'}
                      </div>
                      {p.lastError && (
                        <div className="text-xs text-red-600 mt-1 truncate" title={p.lastError}>
                          {p.lastError}
                        </div>
                      )}
                    </div>

                    <div>
                      <select
                        aria-label={`${p.name} default model`}
                        value={p.model}
                        onChange={(e) => {
                          const next = list.map((x) =>
                            x.id === p.id ? { ...x, model: e.target.value } : x,
                          );
                          updateLocalList(next);
                        }}
                        className="sel w-full text-xs truncate"
                      >
                        {p.availableModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="flex justify-between text-xs text-mute mb-1.5 tabular-nums">
                        <span>Quota used</span>
                        <span>{p.quotaUsedPct}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-soft overflow-hidden">
                        <div className="h-full grad bar" style={{ width: `${p.quotaUsedPct}%` }} />
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 md:justify-end">
                      <button
                        type="button"
                        className="iconbtn cursor-pointer"
                        aria-label={`Raise ${p.name} priority`}
                        onClick={() => move(i, -1)}
                      >
                        <Icon n="up" s={15} />
                      </button>
                      <button
                        type="button"
                        className="iconbtn cursor-pointer"
                        aria-label={`Lower ${p.name} priority`}
                        onClick={() => move(i, 1)}
                      >
                        <Icon n="down" s={15} />
                      </button>
                      <Toggle
                        on={p.enabled}
                        label={`Enable ${p.name}`}
                        set={(val) => {
                          const next = list.map((x) =>
                            x.id === p.id ? { ...x, enabled: val } : x,
                          );
                          updateLocalList(next);
                        }}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    {p.hasKey && p.enabled && (
                      <button
                        type="button"
                        disabled={verifyingId === p.id}
                        onClick={() => void verifyProvider(p.id, p.name)}
                        className="text-xs font-semibold text-brand hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Icon n={p.verified ? 'checkCircle' : 'shield'} s={13} />
                        {verifyingId === p.id
                          ? 'Verifying…'
                          : p.verified
                            ? 'Re-verify connection'
                            : 'Verify connection'}
                      </button>
                    )}

                    {!p.isBuiltInGemini && (
                      <>
                        {editingKeyId === p.id ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void saveExternalKey(p.id);
                            }}
                            className="flex flex-wrap items-center gap-2 w-full sm:w-auto"
                          >
                            <input
                              type="password"
                              value={keyInput}
                              onChange={(e) => setKeyInput(e.target.value)}
                              placeholder={`Enter ${p.name} API key`}
                              className="field h-9 px-3 text-xs w-full sm:w-64 text-ink placeholder:text-mute"
                            />
                            <Button type="submit" size="sm">
                              Save key
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setEditingKeyId(null);
                                setKeyInput('');
                              }}
                            >
                              Cancel
                            </Button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingKeyId(p.id);
                                setKeyInput('');
                              }}
                              className="text-xs font-semibold text-ink hover:text-brand flex items-center gap-1 cursor-pointer"
                            >
                              <Icon n="key" s={13} />
                              {p.hasKey ? 'Update key' : 'Add server key'}
                            </button>
                            {p.hasKey && p.keySource === 'vault' && (
                              <button
                                type="button"
                                onClick={() => void removeExternalKey(p.id)}
                                className="text-xs font-semibold text-mute hover:text-red-600 cursor-pointer"
                              >
                                Remove key
                              </button>
                            )}
                          </>
                        )}
                      </>
                    )}

                    {(p.status === 'Cooldown' || p.status === 'Invalid key') && (
                      <button
                        type="button"
                        onClick={async () => {
                          await authFetch(`/api/providers/reset/${p.id}`, { method: 'POST' });
                          await fetchRuntimeStatus();
                        }}
                        className="text-xs font-semibold text-brand hover:underline cursor-pointer"
                      >
                        Restore provider
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center gap-3">
            <Button onClick={() => void savePriority()}>Save priority</Button>
            <Button
              variant="secondary"
              onClick={() => {
                setCapabilityOverrides(activeCap, []);
                void fetchRuntimeStatus();
              }}
            >
              Reset defaults
            </Button>
          </div>
        </div>
      )}

      {activeTab === 'models' && (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap gap-2">
            {MODEL_FILTERS.map((x) => (
              <button
                key={x}
                type="button"
                aria-pressed={modelFilter === x}
                onClick={() => setModelFilter(x)}
                className="chip cursor-pointer"
              >
                {x}
              </button>
            ))}
          </div>

          <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredModels.map((m) => {
              const isFav = favoriteModels.includes(m.name);
              return (
                <div
                  key={m.id}
                  className="p-5 rounded-2xl bg-surface border border-line shadow-soft hover:border-brand/40 transition flex flex-col"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[12px] font-semibold text-mute">{m.providerName}</div>
                      <div className="font-display font-extrabold text-[16px] mt-0.5">{m.name}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void toggleFavModel(m.name)}
                      aria-label={isFav ? 'Remove favorite' : 'Add favorite'}
                      className={`transition cursor-pointer ${
                        isFav ? 'text-brand' : 'text-mute hover:text-brand'
                      }`}
                    >
                      <Icon n="star" s={17} filled={isFav} />
                    </button>
                  </div>

                  <div className="text-[12px] text-mute mt-2.5">
                    {m.type} · {m.contextWindow === 'Media' ? 'Media' : `${m.contextWindow} context`}
                  </div>

                  <div className="text-[13.5px] text-mute mt-2 flex-1 leading-snug">{m.note}</div>

                  <button
                    type="button"
                    onClick={() => openModelWorkspace(m)}
                    className="mt-4 w-full py-2 rounded-xl bg-soft text-brand text-xs font-bold hover:brightness-95 transition cursor-pointer"
                  >
                    Use in {m.type}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'usage' && (
        <div className="flex flex-col gap-6">
          <div className="flex items-center gap-2">
            {(['7d', '30d'] as const).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={range === r}
                onClick={() => setRange(r)}
                className="chip cursor-pointer"
              >
                Last {r === '7d' ? '7 days' : '30 days'}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-px bg-line rounded-2xl overflow-hidden border border-line shadow-soft">
            {kpis.map(([label, val]) => (
              <div key={label} className="bg-surface p-5">
                <div className="text-[13px] text-mute font-semibold">{label}</div>
                <div className="font-display text-[26px] font-extrabold mt-1 tracking-tight tabular-nums">
                  {loadingUsage ? '—' : val}
                </div>
              </div>
            ))}
          </div>

          <div className="bg-surface border border-line rounded-2xl p-6 shadow-soft">
            <div className="font-display font-bold mb-6">Requests per day</div>
            <div className="flex items-end gap-1.5 h-48">
              {dailyBuckets.map((d, i) => (
                <div
                  key={i + range}
                  title={`${d} requests`}
                  className="flex-1 rounded-t-md bar hover:opacity-80"
                  style={{
                    height: `${Math.max(4, (d / maxBucket) * 100)}%`,
                    background: 'linear-gradient(180deg, #9951E8, #6867E8)',
                    opacity: d === 0 ? 0.16 : 0.55 + (d / maxBucket) * 0.45,
                  }}
                />
              ))}
            </div>
          </div>

          <div className="bg-surface border border-line rounded-2xl p-6 shadow-soft">
            <div className="font-display font-bold mb-5">Provider success rate</div>
            {providerStats.length === 0 ? (
              <p className="text-sm text-mute">
                Run a chat, image, search, or audio request to record provider metrics.
              </p>
            ) : (
              <div className="flex flex-col gap-4">
                {providerStats.map((ps) => (
                  <div key={ps.name}>
                    <div className="flex justify-between text-sm mb-1.5 tabular-nums">
                      <span className="font-semibold">
                        {ps.name} <span className="text-xs text-mute font-normal">({ps.count} req)</span>
                      </span>
                      <span className="text-mute">{ps.rate}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-soft overflow-hidden">
                      <div className="h-full grad bar" style={{ width: `${ps.rate}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
