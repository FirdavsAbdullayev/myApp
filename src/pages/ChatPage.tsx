import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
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
  updateDoc,
  where,
} from 'firebase/firestore';
import { authFetch, db, handleFirestoreError, OperationType } from '../lib/firebase.ts';
import { streamBrowserLocalChat } from '../lib/localOllama.ts';
import { logUsageEvent } from '../lib/usageLogger.ts';
import { HEADER_CHAT_MODELS } from '../shared/catalog.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Composer, type ComposerAttachment } from '../components/Composer.tsx';
import { Icon } from '../components/Icons.tsx';
import { MarkdownView } from '../components/MarkdownView.tsx';
import { ErrorBanner } from '../components/ui.tsx';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model: string;
  provider: string;
  attachmentNames?: string[];
}

interface ConversationSummary {
  id: string;
  title: string;
  model: string;
  lastMessagePreview: string;
}

export const ChatPage: React.FC<{ user: User }> = ({ user }) => {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const {
    model,
    setModel,
    routingMode,
    localModels,
    activeLocalModel,
    localGatewayUrl,
    localGatewayToken,
    saveHistory,
    streamResponses,
    providerOverrides,
    favoriteIds,
    toggleFavoriteId,
    pushNotification,
    pushToast,
  } = useAppStore();

  const [activeConvId, setActiveConvId] = useState<string | null>(conversationId || null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [v, setV] = useState('');
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [activeMeta, setActiveMeta] = useState<{ provider: string; model: string } | null>(null);
  const [error, setError] = useState('');
  const [fallbackOffer, setFallbackOffer] = useState<{
    error: string;
    localModel: string;
    capabilityNotice?: string;
    retryPrompt: string;
    retryAttachments: ComposerAttachment[];
    retryHistory: ChatMessage[];
  } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const seededRef = useRef(false);

  useEffect(() => {
    if (location.search.includes('new=1')) {
      setActiveConvId(null);
      setMessages([]);
      setError('');
    } else if (conversationId) {
      setActiveConvId(conversationId);
    }
  }, [conversationId, location.search]);

  useEffect(() => {
    const q = query(
      collection(db, 'conversations'),
      where('ownerId', '==', user.uid),
      limit(60),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.updatedAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              title: String(data.title || 'Untitled chat'),
              model: String(data.model || model),
              lastMessagePreview: String(data.lastMessagePreview || ''),
              updatedMs: ts?.toMillis ? ts.toMillis() : Date.now(),
            };
          })
          .sort((a, b) => {
            const aFav = favoriteIds.includes(`chat:${a.id}`) ? 1 : 0;
            const bFav = favoriteIds.includes(`chat:${b.id}`) ? 1 : 0;
            if (aFav !== bFav) return bFav - aFav;
            return b.updatedMs - a.updatedMs;
          })
          .slice(0, 30)
          .map(({ id, title, model: convModel, lastMessagePreview }) => ({
            id,
            title,
            model: convModel,
            lastMessagePreview,
          }));
        setConversations(rows);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'conversations'),
    );
    return unsub;
  }, [favoriteIds, user.uid]);

  useEffect(() => {
    if (!activeConvId) {
      setMessages([]);
      return;
    }
    const q = query(
      collection(db, 'conversations', activeConvId, 'messages'),
      where('ownerId', '==', user.uid),
      limit(200),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.createdAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              role: (data.role as 'user' | 'assistant') || 'user',
              content: String(data.content || ''),
              model: String(data.model || model),
              provider: String(data.provider || 'Google Gemini'),
              attachmentNames: (data.attachmentNames as string[]) || [],
              createdMs: ts?.toMillis ? ts.toMillis() : Date.now(),
            };
          })
          .sort((a, b) => a.createdMs - b.createdMs)
          .map(({ id, role, content, model: msgModel, provider, attachmentNames }) => ({
            id,
            role,
            content,
            model: msgModel,
            provider,
            attachmentNames,
          }));
        setMessages(rows);
      },
      (err) =>
        handleFirestoreError(err, OperationType.LIST, `conversations/${activeConvId}/messages`),
    );
    return unsub;
  }, [activeConvId, user.uid]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText]);

  const sendMessage = async (
    promptText: string,
    atts: ComposerAttachment[] = [],
    historyOverride?: ChatMessage[],
    allowLocalFallback = false,
  ) => {
    const clean = promptText.trim();
    if ((!clean && atts.length === 0) || busy) return;

    setError('');
    setFallbackOffer(null);
    setBusy(true);
    setStreamingText('');
    setActiveMeta(null);

    const baseMessages = historyOverride ?? messages;
    const optimisticUser: ChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: clean || '(Attached file)',
      model,
      provider: 'User',
      attachmentNames: atts.map((a) => a.name),
    };

    if (!allowLocalFallback && (!activeConvId || !saveHistory || !navigator.onLine)) {
      setMessages([...baseMessages, optimisticUser]);
    }

    let convId = activeConvId;
    const title = (clean || atts[0]?.name || 'New conversation').slice(0, 175);

    try {
      const controller = new AbortController();
      abortRef.current = controller;

      const payloadMessages = [...baseMessages, optimisticUser].map((m) => ({
        role: m.role,
        content: m.content,
      }));

      // Pure offline PWA browser-to-localhost execution when browser has no internet
      if (!navigator.onLine && (routingMode === 'offline' || routingMode === 'auto')) {
        const localModelName =
          model.toLowerCase().startsWith('ollama:')
            ? model.replace(/^ollama:/i, '')
            : activeLocalModel || localModels[0]?.name;
        if (!localModelName) {
          throw new Error('You are offline and no local Ollama model is selected. Configure your local gateway in Offline AI.');
        }
        setActiveMeta({ provider: 'Ollama (Direct Local)', model: localModelName });
        let fullReply = '';
        await streamBrowserLocalChat({
          baseUrl: localGatewayUrl,
          bearerToken: localGatewayToken,
          model: localModelName,
          messages: payloadMessages,
          attachments: atts,
          signal: controller.signal,
          onToken: (chunk) => {
            fullReply += chunk;
            if (streamResponses) setStreamingText(fullReply);
          },
        });
        if (fullReply) {
          setMessages((prev) => [
            ...prev,
            {
              id: `local-a-${Date.now()}`,
              role: 'assistant',
              content: fullReply,
              model: localModelName,
              provider: 'Ollama (Direct Local)',
            },
          ]);
        }
        return;
      }

      if (saveHistory && !allowLocalFallback) {
        if (!convId) {
          const convDoc = await addDoc(collection(db, 'conversations'), {
            ownerId: user.uid,
            title,
            model: model.slice(0, 115),
            provider: routingMode === 'offline' ? 'Ollama (Local)' : 'Google Gemini',
            lastMessagePreview: clean.slice(0, 380),
            messageCount: 1,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          convId = convDoc.id;
          setActiveConvId(convId);
          navigate(`/chat/${convId}`, { replace: true });
        }

        await addDoc(collection(db, 'conversations', convId, 'messages'), {
          ownerId: user.uid,
          conversationId: convId,
          role: 'user',
          content: (clean || '(Attached file)').slice(0, 64000),
          model: model.slice(0, 115),
          provider: 'User',
          ...(atts.length > 0 ? { attachmentNames: atts.slice(0, 10).map((a) => a.name.slice(0, 150)) } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const res = await authFetch('/api/ai/chat', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          messages: payloadMessages,
          attachments: atts,
          model,
          routingMode,
          allowLocalFallback,
          overrides: providerOverrides.chat || [],
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error || 'Failed to stream response.');
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('Streaming unavailable.');

      const decoder = new TextDecoder();
      let buffer = '';
      let fullReply = '';
      let usedProvider = 'Google Gemini';
      let usedModel = model;
      let tokensIn = 0;
      let tokensOut = 0;
      let latencyMs = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const evBlock of events) {
          const lines = evBlock.split('\n');
          let eventName = 'message';
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataLine = line.slice(5).trim();
          }
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine) as {
            text?: string;
            provider?: string;
            model?: string;
            fallbackFrom?: string;
            capabilityNotice?: string;
            localModel?: string;
            tokensIn?: number;
            tokensOut?: number;
            latencyMs?: number;
            error?: string;
          };

          if (eventName === 'meta') {
            usedProvider = payload.provider || usedProvider;
            usedModel = payload.model || usedModel;
            setActiveMeta({ provider: usedProvider, model: usedModel });
            if (payload.fallbackFrom) {
              const detail = `Switched from ${payload.fallbackFrom} to ${usedProvider}.`;
              pushNotification('Provider rotated', detail);
              pushToast('Provider rotated', detail, 'info');
            }
            if (payload.capabilityNotice) {
              pushToast('Local model notice', payload.capabilityNotice, 'info');
            }
          } else if (eventName === 'token' && payload.text) {
            fullReply += payload.text;
            if (streamResponses) {
              setStreamingText(fullReply);
            }
          } else if (eventName === 'done') {
            tokensIn = payload.tokensIn || 0;
            tokensOut = payload.tokensOut || 0;
            latencyMs = payload.latencyMs || 0;
          } else if (eventName === 'fallback_offer') {
            setFallbackOffer({
              error: payload.error || 'Cloud providers unavailable.',
              localModel: payload.localModel || 'local Ollama model',
              capabilityNotice: payload.capabilityNotice,
              retryPrompt: clean,
              retryAttachments: atts,
              retryHistory: baseMessages,
            });
            return;
          } else if (eventName === 'error') {
            throw new Error(payload.error || 'AI provider error.');
          }
        }
      }

      if (fullReply) {
        if (saveHistory && convId) {
          await addDoc(collection(db, 'conversations', convId, 'messages'), {
            ownerId: user.uid,
            conversationId: convId,
            role: 'assistant',
            content: fullReply.slice(0, 64000),
            model: usedModel.slice(0, 115),
            provider: usedProvider.slice(0, 75),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await updateDoc(doc(db, 'conversations', convId), {
            model: usedModel.slice(0, 115),
            provider: usedProvider.slice(0, 75),
            lastMessagePreview: fullReply.slice(0, 380),
            messageCount: baseMessages.length + 2,
            updatedAt: serverTimestamp(),
          });
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: `local-a-${Date.now()}`,
              role: 'assistant',
              content: fullReply,
              model: usedModel,
              provider: usedProvider,
            },
          ]);
        }

        await logUsageEvent({
          capability: 'chat',
          provider: usedProvider,
          model: usedModel,
          status: 'success',
          tokensInput: tokensIn,
          tokensOutput: tokensOut,
          latencyMs,
        });
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        if (streamingText && saveHistory && convId) {
          await addDoc(collection(db, 'conversations', convId, 'messages'), {
            ownerId: user.uid,
            conversationId: convId,
            role: 'assistant',
            content: streamingText.slice(0, 64000),
            model: model.slice(0, 115),
            provider: (activeMeta?.provider || 'Google Gemini').slice(0, 75),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        const msg = err instanceof Error ? err.message : 'Request failed.';
        setError(msg);
        await logUsageEvent({
          capability: 'chat',
          provider: activeMeta?.provider || 'Router',
          model,
          status: 'error',
          errorCode: msg.slice(0, 80),
        });
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
      setStreamingText('');
    }
  };

  useEffect(() => {
    const state = location.state as {
      seedPrompt?: string;
      seedAttachments?: ComposerAttachment[];
    } | null;
    if (state?.seedPrompt && !seededRef.current) {
      seededRef.current = true;
      void sendMessage(state.seedPrompt, state.seedAttachments || [], []);
    }
  }, [location.state]);

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleRegenerate = (assistantIdx: number) => {
    const prior = messages.slice(0, assistantIdx);
    const lastUserIdx = [...prior].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIdx === -1) return;
    const actualUserIdx = prior.length - 1 - lastUserIdx;
    const targetUser = prior[actualUserIdx];
    void sendMessage(targetUser.content, [], prior.slice(0, actualUserIdx));
  };

  const handleRenameConversation = async (id: string) => {
    if (!renameTitle.trim()) return;
    try {
      await updateDoc(doc(db, 'conversations', id), {
        title: renameTitle.trim().slice(0, 180),
        updatedAt: serverTimestamp(),
      });
      setRenamingId(null);
      pushToast('Conversation renamed', renameTitle.trim(), 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${id}`);
    }
  };

  const handleDeleteConversation = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'conversations', id));
      if (activeConvId === id) {
        setActiveConvId(null);
        setMessages([]);
        navigate('/chat?new=1', { replace: true });
      }
      pushToast('Conversation deleted');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `conversations/${id}`);
    }
  };

  const isActiveFav = activeConvId ? favoriteIds.includes(`chat:${activeConvId}`) : false;

  return (
    <div className="max-w-3xl mx-auto flex flex-col gap-5 pb-48 md:pb-6 min-h-[calc(100vh-10rem)]">
      {/* Conversation Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setHistoryOpen((o) => !o)}
            className="chip flex items-center gap-2 cursor-pointer"
          >
            <Icon n="clock" s={14} />
            History ({conversations.length})
          </button>

          {activeConvId && (
            <button
              type="button"
              onClick={() => toggleFavoriteId(`chat:${activeConvId}`)}
              aria-label={isActiveFav ? 'Unstar conversation' : 'Star conversation'}
              className={`chip flex items-center gap-1.5 cursor-pointer ${
                isActiveFav ? '!text-brand !border-brand/40' : ''
              }`}
            >
              <Icon n="star" s={13} filled={isActiveFav} />
              {isActiveFav ? 'Starred' : 'Star'}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            seededRef.current = false;
            setActiveConvId(null);
            setMessages([]);
            navigate('/chat?new=1');
          }}
          className="text-xs font-bold text-brand hover:underline flex items-center gap-1 cursor-pointer"
        >
          <Icon n="plus" s={14} />
          New chat
        </button>
      </div>

      {historyOpen && (
        <div className="enter bg-surface border border-line rounded-2xl shadow-soft p-3 flex flex-col gap-1 max-h-64 overflow-y-auto">
          {conversations.length === 0 ? (
            <p className="text-xs text-mute p-2">No saved conversations yet.</p>
          ) : (
            conversations.map((c) => {
              const cFav = favoriteIds.includes(`chat:${c.id}`);
              return (
                <div
                  key={c.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-sm ${
                    activeConvId === c.id ? 'bg-soft text-brand font-semibold' : 'hover:bg-soft'
                  }`}
                >
                  {renamingId === c.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleRenameConversation(c.id);
                      }}
                      className="flex-1 flex gap-2"
                    >
                      <input
                        value={renameTitle}
                        onChange={(e) => setRenameTitle(e.target.value)}
                        autoFocus
                        className="field h-8 px-2.5 text-xs flex-1 text-ink"
                      />
                      <button type="submit" className="text-xs font-bold text-brand">
                        Save
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveConvId(c.id);
                        setHistoryOpen(false);
                        navigate(`/chat/${c.id}`);
                      }}
                      className="flex-1 text-left truncate flex items-center gap-2 cursor-pointer"
                    >
                      {cFav && <Icon n="star" s={12} filled className="text-brand shrink-0" />}
                      <span className="truncate">{c.title}</span>
                    </button>
                  )}

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={cFav ? 'Unstar conversation' : 'Star conversation'}
                      onClick={() => toggleFavoriteId(`chat:${c.id}`)}
                      className={`p-1.5 cursor-pointer ${cFav ? 'text-brand' : 'text-mute hover:text-brand'}`}
                    >
                      <Icon n="star" s={13} filled={cFav} />
                    </button>
                    <button
                      type="button"
                      aria-label="Rename conversation"
                      onClick={() => {
                        setRenamingId(c.id);
                        setRenameTitle(c.title);
                      }}
                      className="p-1.5 text-mute hover:text-brand cursor-pointer"
                    >
                      <Icon n="edit" s={13} />
                    </button>
                    <button
                      type="button"
                      aria-label="Delete conversation"
                      onClick={() => void handleDeleteConversation(c.id)}
                      className="p-1.5 text-mute hover:text-red-600 cursor-pointer"
                    >
                      <Icon n="trash" s={13} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 flex flex-col gap-5 justify-end">
        {messages.length === 0 && !busy && (
          <div className="flex gap-3 enter">
            <div className="grad w-8 h-8 rounded-lg grid place-items-center text-white shrink-0 mt-0.5">
              <Icon n="sparkle" s={15} />
            </div>
            <div className="max-w-[85%] md:max-w-[80%] px-4 py-3 text-[15px] leading-relaxed rounded-2xl bg-surface border border-line shadow-soft rounded-tl-md">
              Hi {(user.displayName || 'Firdavs').split(' ')[0]}. What shall we work on today?
            </div>
          </div>
        )}

        {messages.map((m, idx) => (
          <div
            key={m.id}
            className={`group flex gap-3 enter ${m.role === 'user' ? 'justify-end' : ''}`}
          >
            {m.role === 'assistant' && (
              <div className="grad w-8 h-8 rounded-lg grid place-items-center text-white shrink-0 mt-0.5">
                <Icon n="sparkle" s={15} />
              </div>
            )}

            <div className="max-w-[90%] sm:max-w-[85%] md:max-w-[82%] min-w-0 flex flex-col gap-1.5">
              {editingMsgId === m.id ? (
                <div className="bg-surface border border-line rounded-2xl p-3 flex flex-col gap-2 shadow-soft">
                  <textarea
                    value={editingText}
                    onChange={(e) => setEditingText(e.target.value)}
                    rows={3}
                    className="w-full bg-transparent outline-none text-sm text-ink resize-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingMsgId(null)}
                      className="text-xs font-semibold text-mute"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const updated = editingText.trim();
                        setEditingMsgId(null);
                        if (updated) {
                          void sendMessage(updated, [], messages.slice(0, idx));
                        }
                      }}
                      className="grad text-white text-xs font-bold px-3 py-1.5 rounded-lg"
                    >
                      Resend
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  className={`px-4 py-3 text-[15px] leading-relaxed rounded-2xl ${
                    m.role === 'user'
                      ? 'grad text-white rounded-br-md shadow-soft'
                      : 'bg-surface border border-line rounded-tl-md shadow-soft'
                  }`}
                >
                  {m.attachmentNames && m.attachmentNames.length > 0 && (
                    <div className="text-xs opacity-85 mb-1.5 font-semibold">
                      Attached: {m.attachmentNames.join(', ')}
                    </div>
                  )}
                  {m.role === 'assistant' ? (
                    <MarkdownView content={m.content} />
                  ) : (
                    <div className="whitespace-pre-wrap">{m.content}</div>
                  )}
                </div>
              )}

              <div
                className={`flex flex-wrap items-center gap-3 px-1 text-[11.5px] text-mute opacity-90 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition ${
                  m.role === 'user' ? 'justify-end' : ''
                }`}
              >
                {m.role === 'assistant' && (
                  <>
                    <span>
                      {m.provider} · {m.model}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(m.id, m.content)}
                      className="hover:text-brand flex items-center gap-1 cursor-pointer"
                    >
                      <Icon n={copiedId === m.id ? 'check' : 'copy'} s={12} />
                      {copiedId === m.id ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRegenerate(idx)}
                      className="hover:text-brand flex items-center gap-1 cursor-pointer"
                    >
                      <Icon n="refresh" s={12} />
                      Regenerate
                    </button>
                  </>
                )}
                {m.role === 'user' && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMsgId(m.id);
                      setEditingText(m.content);
                    }}
                    className="hover:text-brand flex items-center gap-1 cursor-pointer"
                  >
                    <Icon n="edit" s={12} />
                    Edit
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}

        {busy && (
          <div className="flex gap-3 enter">
            <div className="grad w-8 h-8 rounded-lg grid place-items-center text-white shrink-0 mt-0.5">
              <Icon n="sparkle" s={15} />
            </div>
            {streamingText ? (
              <div className="max-w-[85%] md:max-w-[80%] px-4 py-3 rounded-2xl bg-surface border border-line shadow-soft rounded-tl-md">
                <MarkdownView content={streamingText} />
                {activeMeta && (
                  <div className="text-[11px] text-mute mt-2">
                    {activeMeta.provider} · {activeMeta.model}
                  </div>
                )}
              </div>
            ) : (
              <div className="shimmer h-10 w-44 rounded-2xl" />
            )}
          </div>
        )}

        <ErrorBanner message={error} onDismiss={() => setError('')} />

        {fallbackOffer && (
          <div className="p-4 rounded-2xl bg-soft border border-brand/30 shadow-soft flex flex-col gap-2.5 text-sm">
            <div className="font-bold text-brand">Cloud providers unavailable — Local Ollama Ready</div>
            <p className="text-xs text-ink leading-relaxed">{fallbackOffer.error}</p>
            {fallbackOffer.capabilityNotice && (
              <p className="text-xs text-mute leading-relaxed">{fallbackOffer.capabilityNotice}</p>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  const offer = fallbackOffer;
                  setFallbackOffer(null);
                  void sendMessage(offer.retryPrompt, offer.retryAttachments, offer.retryHistory, true);
                }}
                className="grad text-white text-xs font-bold px-3.5 py-2 rounded-xl cursor-pointer"
              >
                Retry locally with Ollama ({fallbackOffer.localModel})
              </button>
              <button
                type="button"
                onClick={() => setFallbackOffer(null)}
                className="chip text-xs cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="fixed md:static bottom-[54px] md:bottom-auto inset-x-0 px-3 sm:px-4 md:px-0 pb-3 md:pb-0 bg-gradient-to-t from-bg via-bg to-transparent md:bg-none">
        <div className="max-w-3xl mx-auto">
          <Composer
            v={v}
            set={setV}
            onSend={() => {
              const text = v;
              const atts = attachments;
              setV('');
              setAttachments([]);
              void sendMessage(text, atts);
            }}
            onStop={handleStop}
            busy={busy}
            ph="Message Firdavs AI…"
            model={model}
            setModel={setModel}
            models={[...HEADER_CHAT_MODELS, ...localModels.map((lm) => `ollama:${lm.name}`)]}
            attachments={attachments}
            onAttach={(files) => setAttachments((prev) => [...prev, ...files].slice(0, 5))}
            onRemoveAttachment={(idx) =>
              setAttachments((prev) => prev.filter((_, i) => i !== idx))
            }
          />
        </div>
      </div>
    </div>
  );
};
