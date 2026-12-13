import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { User } from 'firebase/auth';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase.ts';
import { MODEL_CATALOG } from '../shared/catalog.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Icon } from './Icons.tsx';
import { Modal } from './ui.tsx';

interface SearchIndexItem {
  id: string;
  kind: 'action' | 'chat' | 'creation' | 'search' | 'model';
  title: string;
  subtitle: string;
  icon: string;
  run: () => void;
}

export const CommandPalette: React.FC<{ user: User }> = ({ user }) => {
  const navigate = useNavigate();
  const { cmdOpen, setCmdOpen, dark, setDark, setModel, pushToast } = useAppStore();
  const [q, setQ] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [chats, setChats] = useState<Array<{ id: string; title: string; model: string }>>([]);
  const [creations, setCreations] = useState<Array<{ id: string; type: string; prompt: string }>>([]);
  const [searches, setSearches] = useState<Array<{ id: string; query: string }>>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!cmdOpen) return;
    setQ('');
    setSelectedIdx(0);
    setTimeout(() => inputRef.current?.focus(), 30);

    const unsubChats = onSnapshot(
      query(collection(db, 'conversations'), where('ownerId', '==', user.uid), limit(25)),
      (snap) => {
        setChats(
          snap.docs.map((d) => ({
            id: d.id,
            title: String(d.data().title || 'Untitled chat'),
            model: String(d.data().model || ''),
          })),
        );
      },
      () => {},
    );

    const unsubCreations = onSnapshot(
      query(collection(db, 'creations'), where('ownerId', '==', user.uid), limit(25)),
      (snap) => {
        setCreations(
          snap.docs.map((d) => ({
            id: d.id,
            type: String(d.data().type || 'image'),
            prompt: String(d.data().prompt || ''),
          })),
        );
      },
      () => {},
    );

    const unsubSearches = onSnapshot(
      query(collection(db, 'searches'), where('ownerId', '==', user.uid), limit(15)),
      (snap) => {
        setSearches(
          snap.docs.map((d) => ({
            id: d.id,
            query: String(d.data().query || ''),
          })),
        );
      },
      () => {},
    );

    return () => {
      unsubChats();
      unsubCreations();
      unsubSearches();
    };
  }, [cmdOpen, user.uid]);

  const items = useMemo<SearchIndexItem[]>(() => {
    const closeAnd = (fn: () => void) => () => {
      setCmdOpen(false);
      fn();
    };

    const actions: SearchIndexItem[] = [
      { id: 'act-new-chat', kind: 'action', title: 'New AI Chat', subtitle: 'Shortcut: Cmd/Ctrl + Shift + N', icon: 'plus', run: closeAnd(() => navigate('/chat?new=1')) },
      { id: 'act-home', kind: 'action', title: 'Home Workspace', subtitle: 'Overview & universal prompt', icon: 'home', run: closeAnd(() => navigate('/')) },
      { id: 'act-studio-img', kind: 'action', title: 'AI Studio · Image', subtitle: 'Generate or restyle images', icon: 'image', run: closeAnd(() => navigate('/studio?tab=image')) },
      { id: 'act-studio-vid', kind: 'action', title: 'AI Studio · Video', subtitle: 'Text or image to video clips', icon: 'video', run: closeAnd(() => navigate('/studio?tab=video')) },
      { id: 'act-studio-aud', kind: 'action', title: 'AI Studio · Audio', subtitle: 'Speech synthesis & transcription', icon: 'audio', run: closeAnd(() => navigate('/studio?tab=audio')) },
      { id: 'act-coding', kind: 'action', title: 'AI Coding', subtitle: 'Focused code editor & assistant', icon: 'code', run: closeAnd(() => navigate('/coding')) },
      { id: 'act-search', kind: 'action', title: 'AI Search', subtitle: 'Web research with verified citations', icon: 'search', run: closeAnd(() => navigate('/search')) },
      { id: 'act-offline-ai', kind: 'action', title: 'Offline AI (Ollama)', subtitle: 'Local models, gateway & offline chat', icon: 'cpu', run: closeAnd(() => navigate('/offline-ai')) },
      { id: 'act-bots', kind: 'action', title: 'Telegram Bots', subtitle: 'Assistant & Control bot configuration', icon: 'bot', run: closeAnd(() => navigate('/bots')) },
      { id: 'act-providers', kind: 'action', title: 'API & Models', subtitle: 'Providers, keys, model catalog, usage', icon: 'plug', run: closeAnd(() => navigate('/providers')) },
      { id: 'act-settings', kind: 'action', title: 'Settings', subtitle: 'Profile, theme, language, security', icon: 'gear', run: closeAnd(() => navigate('/settings')) },
      { id: 'act-theme', kind: 'action', title: dark ? 'Switch to Light Mode' : 'Switch to Dark Mode', subtitle: 'Appearance preference', icon: dark ? 'sun' : 'moon', run: closeAnd(() => setDark(!dark)) },
    ];

    const chatItems: SearchIndexItem[] = chats.map((c) => ({
      id: `chat-${c.id}`,
      kind: 'chat',
      title: c.title,
      subtitle: `Conversation · ${c.model}`,
      icon: 'chat',
      run: closeAnd(() => navigate(`/chat/${c.id}`)),
    }));

    const creationItems: SearchIndexItem[] = creations.map((c) => ({
      id: `cr-${c.id}`,
      kind: 'creation',
      title: c.prompt || `${c.type} generation`,
      subtitle: `AI Studio · ${c.type}`,
      icon: c.type === 'video' ? 'video' : c.type === 'audio' ? 'audio' : 'image',
      run: closeAnd(() => navigate(`/studio?tab=${c.type}`)),
    }));

    const searchItems: SearchIndexItem[] = searches.map((s) => ({
      id: `sr-${s.id}`,
      kind: 'search',
      title: s.query,
      subtitle: 'AI Search history',
      icon: 'search',
      run: closeAnd(() => navigate('/search')),
    }));

    const modelItems: SearchIndexItem[] = MODEL_CATALOG.map((m) => ({
      id: `mod-${m.id}`,
      kind: 'model',
      title: m.name,
      subtitle: `${m.providerName} · ${m.type} · ${m.contextWindow}`,
      icon: 'layers',
      run: closeAnd(() => {
        if (m.capability === 'chat') {
          setModel(m.name);
          pushToast('Default model updated', `${m.name} selected`, 'success');
          navigate('/chat?new=1');
        } else if (m.capability === 'image' || m.capability === 'video' || m.capability === 'audio') {
          navigate(`/studio?tab=${m.capability}`);
        } else {
          navigate(`/${m.capability}`);
        }
      }),
    }));

    const all = [...actions, ...chatItems, ...creationItems, ...searchItems, ...modelItems];
    const queryLower = q.trim().toLowerCase();
    if (!queryLower) return all.slice(0, 14);
    return all
      .filter(
        (item) =>
          item.title.toLowerCase().includes(queryLower) ||
          item.subtitle.toLowerCase().includes(queryLower),
      )
      .slice(0, 18);
  }, [chats, creations, dark, navigate, pushToast, q, searches, setCmdOpen, setDark, setModel]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && items[selectedIdx]) {
      e.preventDefault();
      items[selectedIdx].run();
    }
  };

  return (
    <Modal open={cmdOpen} onClose={() => setCmdOpen(false)} maxWidth="max-w-lg">
      <div className="p-3 border-b border-line flex items-center gap-2.5">
        <Icon n="search" s={17} className="text-mute shrink-0" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSelectedIdx(0);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Search conversations, creations, models, or jump to a workspace…"
          className="flex-1 bg-transparent outline-none text-sm text-ink placeholder:text-mute"
        />
        <kbd className="text-[11px] font-mono text-mute px-1.5 py-0.5 rounded border border-line">
          ESC
        </kbd>
      </div>

      <div className="max-h-80 overflow-y-auto p-2">
        {items.length === 0 ? (
          <div className="py-10 text-center text-sm text-mute">No matching items found.</div>
        ) : (
          items.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={item.run}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition cursor-pointer ${
                idx === selectedIdx ? 'bg-soft text-brand' : 'text-ink hover:bg-soft/60'
              }`}
            >
              <div
                className={`w-8 h-8 rounded-lg grid place-items-center shrink-0 ${
                  idx === selectedIdx ? 'bg-brand text-white' : 'bg-soft text-mute'
                }`}
              >
                <Icon n={item.icon} s={15} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold truncate">{item.title}</div>
                <div className="text-[12px] text-mute truncate">{item.subtitle}</div>
              </div>
              <span className="text-[11px] text-mute capitalize shrink-0">{item.kind}</span>
            </button>
          ))
        )}
      </div>
    </Modal>
  );
};
