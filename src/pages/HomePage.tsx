import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { User } from 'firebase/auth';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase.ts';
import { t } from '../lib/i18n.ts';
import { MODEL_CATALOG } from '../shared/catalog.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Composer, type ComposerAttachment } from '../components/Composer.tsx';
import { Icon } from '../components/Icons.tsx';

const HOME_WORKSPACES = [
  {
    id: 'chat',
    label: 'AI Chat',
    icon: 'chat',
    path: '/chat',
    desc: 'Multi-provider streaming conversations with file vision and history.',
  },
  {
    id: 'studio',
    label: 'AI Studio',
    icon: 'wand',
    path: '/studio',
    desc: 'Generate images, cinematic videos, voiceovers, and transcripts.',
  },
  {
    id: 'coding',
    label: 'AI Coding',
    icon: 'code',
    path: '/coding',
    desc: 'Clean code editor paired with explain, debug, and apply tools.',
  },
  {
    id: 'search',
    label: 'AI Search',
    icon: 'search',
    path: '/search',
    desc: 'Live web research backed by verified sources and citations.',
  },
  {
    id: 'providers',
    label: 'API & Models',
    icon: 'plug',
    path: '/providers',
    desc: 'Manage provider keys, routing priorities, and usage analytics.',
  },
];

const PROMPT_TARGETS = ['Chat', 'Image', 'Video', 'Search', 'Coding'];

const QUICK_TASKS = [
  'Draft a launch announcement for my product',
  'Summarize key takeaways from an uploaded PDF',
  'Debug a React hook re-rendering issue',
  'Compare top open-weight LLMs with sources',
];

interface RecentChatItem {
  id: string;
  title: string;
  model: string;
}

interface RecentCreationItem {
  id: string;
  type: 'image' | 'video' | 'audio';
  prompt: string;
  provider: string;
  mediaUrl: string;
}

export const HomePage: React.FC<{ user: User }> = ({ user }) => {
  const navigate = useNavigate();
  const { language, model, setModel, favoriteModels, favoriteIds } = useAppStore();
  const [v, setV] = useState('');
  const [targetIdx, setTargetIdx] = useState(0);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [recentChats, setRecentChats] = useState<RecentChatItem[]>([]);
  const [recentCreations, setRecentCreations] = useState<RecentCreationItem[]>([]);

  useEffect(() => {
    const unsubChats = onSnapshot(
      query(collection(db, 'conversations'), where('ownerId', '==', user.uid), limit(20)),
      (snap) => {
        const rows = snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.updatedAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              title: String(data.title || 'Untitled chat'),
              model: String(data.model || model),
              ms: ts?.toMillis ? ts.toMillis() : 0,
            };
          })
          .sort((a, b) => b.ms - a.ms)
          .slice(0, 4);
        setRecentChats(rows);
      },
      () => {},
    );

    const unsubCreations = onSnapshot(
      query(collection(db, 'creations'), where('ownerId', '==', user.uid), limit(25)),
      (snap) => {
        const rows = snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.createdAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              type: (data.type as RecentCreationItem['type']) || 'image',
              prompt: String(data.prompt || ''),
              provider: String(data.provider || ''),
              mediaUrl: String(data.mediaUrl || ''),
              status: String(data.status || 'completed'),
              ms: ts?.toMillis ? ts.toMillis() : 0,
            };
          })
          .filter((r) => r.status === 'completed')
          .sort((a, b) => b.ms - a.ms)
          .slice(0, 4);
        setRecentCreations(rows);
      },
      () => {},
    );

    return () => {
      unsubChats();
      unsubCreations();
    };
  }, [model, user.uid]);

  const h = new Date().getHours();
  const greetKey = h < 12 ? 'goodMorning' : h < 18 ? 'goodAfternoon' : 'goodEvening';
  const firstName = (user.displayName || user.email?.split('@')[0] || 'Firdavs').split(' ')[0];

  const handleSend = () => {
    const text = v.trim();
    if (!text && attachments.length === 0) return;
    const target = PROMPT_TARGETS[targetIdx];

    if (target === 'Image') {
      navigate('/studio?tab=image', { state: { seedPrompt: text } });
    } else if (target === 'Video') {
      navigate('/studio?tab=video', { state: { seedPrompt: text } });
    } else if (target === 'Search') {
      navigate('/search', { state: { seedQuery: text } });
    } else if (target === 'Coding') {
      navigate('/coding', { state: { seedPrompt: text } });
    } else {
      navigate('/chat?new=1', {
        state: {
          seedPrompt: text,
          seedAttachments: attachments,
        },
      });
    }
    setV('');
    setAttachments([]);
  };

  const favModelItems = MODEL_CATALOG.filter((m) => favoriteModels.includes(m.name)).slice(0, 4);

  return (
    <div className="max-w-4xl mx-auto pt-3 md:pt-8 enter flex flex-col gap-10">
      {/* Greeting + Universal Prompt Composer */}
      <section>
        <p className="text-mute text-sm font-semibold">
          {t(language, greetKey)}, {firstName}
        </p>
        <h2 className="mt-1.5 font-display text-[32px] md:text-[42px] leading-[1.12] font-extrabold tracking-tight [text-wrap:balance]">
          What will you <span className="gtext">build</span> today?
        </h2>

        <div className="mt-6">
          <Composer
            v={v}
            set={setV}
            onSend={handleSend}
            big
            ph={`Ask Firdavs AI (${PROMPT_TARGETS[targetIdx]})…`}
            model={model}
            setModel={setModel}
            tabs={PROMPT_TARGETS}
            tab={targetIdx}
            setTab={setTargetIdx}
            attachments={attachments}
            onAttach={(files) => setAttachments((prev) => [...prev, ...files].slice(0, 5))}
            onRemoveAttachment={(idx) =>
              setAttachments((prev) => prev.filter((_, i) => i !== idx))
            }
            allowAttachments={targetIdx === 0}
          />
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {QUICK_TASKS.map((task) => (
            <button key={task} type="button" onClick={() => setV(task)} className="chip cursor-pointer">
              {task}
            </button>
          ))}
        </div>
      </section>

      {/* Workspaces */}
      <section>
        <div className="flex items-baseline justify-between mb-3.5">
          <h3 className="font-display font-bold text-[15px]">{t(language, 'tools')}</h3>
          <button
            type="button"
            onClick={() => navigate('/providers')}
            className="text-[13px] font-semibold text-brand hover:underline cursor-pointer"
          >
            {t(language, 'browseModels')}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
          {HOME_WORKSPACES.map((tool) => (
            <button
              key={tool.id}
              type="button"
              onClick={() => navigate(tool.path)}
              className="group text-left p-4 rounded-2xl bg-surface border border-line hover:border-brand/40 hover:shadow-soft transition cursor-pointer"
            >
              <div className="w-9 h-9 rounded-xl grid place-items-center text-white grad mb-3 transition group-hover:scale-105">
                <Icon n={tool.icon} s={17} />
              </div>
              <div className="font-display font-bold text-[14px]">{tool.label}</div>
              <div className="text-[12px] text-mute mt-1 leading-snug line-clamp-2">{tool.desc}</div>
            </button>
          ))}
        </div>
      </section>

      {/* Recent Conversations & Universal Generation History */}
      {(recentChats.length > 0 || recentCreations.length > 0) && (
        <section className="grid md:grid-cols-2 gap-5">
          <div className="bg-surface border border-line rounded-2xl p-5 shadow-soft">
            <div className="flex items-center justify-between mb-3.5">
              <h3 className="font-display font-bold text-sm">Recent conversations</h3>
              <button
                type="button"
                onClick={() => navigate('/chat')}
                className="text-xs font-semibold text-brand hover:underline cursor-pointer"
              >
                Open chat
              </button>
            </div>
            {recentChats.length === 0 ? (
              <p className="text-xs text-mute py-4">Start a conversation to see it here.</p>
            ) : (
              <div className="flex flex-col divide-y divide-line">
                {recentChats.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => navigate(`/chat/${c.id}`)}
                    className="py-2.5 flex items-center justify-between gap-3 text-left hover:text-brand transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        n={favoriteIds.includes(`chat:${c.id}`) ? 'star' : 'chat'}
                        s={14}
                        filled={favoriteIds.includes(`chat:${c.id}`)}
                        className="text-mute shrink-0"
                      />
                      <span className="text-[13.5px] font-medium truncate">{c.title}</span>
                    </div>
                    <span className="text-[11.5px] text-mute shrink-0 truncate max-w-[110px]">
                      {c.model}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="bg-surface border border-line rounded-2xl p-5 shadow-soft">
            <div className="flex items-center justify-between mb-3.5">
              <h3 className="font-display font-bold text-sm">Recent studio creations</h3>
              <button
                type="button"
                onClick={() => navigate('/studio')}
                className="text-xs font-semibold text-brand hover:underline cursor-pointer"
              >
                Open studio
              </button>
            </div>
            {recentCreations.length === 0 ? (
              <p className="text-xs text-mute py-4">Generate images, video, or audio to view them here.</p>
            ) : (
              <div className="flex flex-col divide-y divide-line">
                {recentCreations.map((cr) => (
                  <button
                    key={cr.id}
                    type="button"
                    onClick={() => navigate(`/studio?tab=${cr.type}`)}
                    className="py-2.5 flex items-center justify-between gap-3 text-left hover:text-brand transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        n={cr.type === 'video' ? 'video' : cr.type === 'audio' ? 'audio' : 'image'}
                        s={14}
                        className="text-brand shrink-0"
                      />
                      <span className="text-[13.5px] font-medium truncate">
                        {cr.prompt || `${cr.type} creation`}
                      </span>
                    </div>
                    <span className="text-[11.5px] text-mute capitalize shrink-0">{cr.type}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Favorite Models */}
      {favModelItems.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-display font-bold text-sm">Favorite models</h3>
            <button
              type="button"
              onClick={() => navigate('/providers?tab=models')}
              className="text-xs font-semibold text-brand hover:underline cursor-pointer"
            >
              Manage favorites
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
            {favModelItems.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  if (m.capability === 'chat') {
                    setModel(m.name);
                    navigate('/chat?new=1');
                  } else if (m.capability === 'image' || m.capability === 'video' || m.capability === 'audio') {
                    navigate(`/studio?tab=${m.capability}`);
                  } else {
                    navigate(`/${m.capability}`);
                  }
                }}
                className="p-3.5 rounded-xl bg-surface border border-line hover:border-brand/40 text-left transition cursor-pointer"
              >
                <div className="text-[11px] text-mute font-medium">{m.providerName}</div>
                <div className="font-bold text-[13.5px] mt-0.5 truncate">{m.name}</div>
                <div className="text-[11.5px] text-brand mt-1 font-semibold">{m.type}</div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
