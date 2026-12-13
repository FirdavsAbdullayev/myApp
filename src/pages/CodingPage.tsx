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
  updateDoc,
  where,
} from 'firebase/firestore';
import { authFetch, db, handleFirestoreError, OperationType } from '../lib/firebase.ts';
import { streamBrowserLocalChat } from '../lib/localOllama.ts';
import { logUsageEvent } from '../lib/usageLogger.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Icon } from '../components/Icons.tsx';
import { MarkdownView } from '../components/MarkdownView.tsx';

interface CodingFileItem {
  id: string;
  path: string;
  language: string;
  content: string;
}

interface AssistantMsg {
  role: 'user' | 'assistant';
  content: string;
}

const DEFAULT_FILES: Array<{ path: string; language: string; content: string }> = [
  {
    path: 'src/App.jsx',
    language: 'jsx',
    content: [
      'import { useState } from "react";',
      'import Composer from "./components/Composer";',
      '',
      'export default function App() {',
      '  const [messages, setMessages] = useState([]);',
      '  return <Composer onSend={(text) => setMessages((m) => [...m, text])} />;',
      '}',
    ].join('\n'),
  },
  {
    path: 'src/components/Composer.jsx',
    language: 'jsx',
    content: [
      'export default function Composer({ onSend }) {',
      '  const [value, setValue] = useState("");',
      '',
      '  return (',
      '    <textarea value={value} onChange={e => setValue(e.target.value)} />',
      '  );',
      '}',
    ].join('\n'),
  },
  {
    path: 'src/lib/models.js',
    language: 'javascript',
    content: [
      'export const MODELS = [',
      '  "Gemini 4 Hydrogen",',
      '  "Gemini 4 Neon",',
      '  "Claude Sonnet 4",',
      '];',
    ].join('\n'),
  },
];

export const CodingPage: React.FC<{ user: User }> = ({ user }) => {
  const location = useLocation();
  const {
    model,
    routingMode,
    activeLocalModel,
    localModels,
    localGatewayUrl,
    localGatewayToken,
    providerOverrides,
    pushToast,
  } = useAppStore();
  const [fallbackOffer, setFallbackOffer] = useState<{
    error: string;
    localModel: string;
    capabilityNotice?: string;
    instruction: string;
  } | null>(null);
  const [files, setFiles] = useState<CodingFileItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorText, setEditorText] = useState('');
  const [editingMode, setEditingMode] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [addingFile, setAddingFile] = useState(false);
  const [assistantMsgs, setAssistantMsgs] = useState<AssistantMsg[]>([
    {
      role: 'assistant',
      content: 'Select a file and ask me to generate, explain, debug, or improve your code.',
    },
  ]);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState('');
  const [copied, setCopied] = useState(false);
  const seededRef = useRef(false);
  const promptSeededRef = useRef(false);

  useEffect(() => {
    const q = query(
      collection(db, 'codingFiles'),
      where('ownerId', '==', user.uid),
      limit(60),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        if (snap.empty && !seededRef.current) {
          seededRef.current = true;
          void (async () => {
            for (const f of DEFAULT_FILES) {
              await addDoc(collection(db, 'codingFiles'), {
                ownerId: user.uid,
                path: f.path,
                language: f.language,
                content: f.content,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
          })();
          return;
        }
        const loaded = snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.createdAt as { toMillis?: () => number } | null;
            return {
              id: d.id,
              path: String(data.path || ''),
              language: String(data.language || 'typescript'),
              content: String(data.content || ''),
              createdMs: ts?.toMillis ? ts.toMillis() : Date.now(),
            };
          })
          .sort((a, b) => a.createdMs - b.createdMs)
          .slice(0, 40)
          .map(({ id, path, language, content }) => ({ id, path, language, content }));
        setFiles(loaded);
        if (loaded.length > 0 && (!selectedId || !loaded.some((x) => x.id === selectedId))) {
          setSelectedId(loaded[0].id);
          setEditorText(loaded[0].content);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'codingFiles'),
    );
    return unsub;
  }, [user.uid]);

  const activeFile = files.find((f) => f.id === selectedId) || files[0];

  useEffect(() => {
    if (activeFile) {
      setEditorText(activeFile.content);
    }
  }, [activeFile?.id]);

  const saveCurrentFile = async (nextContent: string) => {
    if (!activeFile) return;
    try {
      await updateDoc(doc(db, 'codingFiles', activeFile.id), {
        content: nextContent.slice(0, 119000),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `codingFiles/${activeFile.id}`);
    }
  };

  const askAssistant = async (instruction: string, allowLocalFallback = false) => {
    if (!instruction.trim() || busy) return;
    const clean = instruction.trim();
    if (!allowLocalFallback) setPrompt('');
    setFallbackOffer(null);
    setBusy(true);
    setStreaming('');

    const fileContext = activeFile
      ? `Active file (${activeFile.path}):\n\`\`\`${activeFile.language}\n${editorText}\n\`\`\`\n\nProject files: ${files.map((f) => f.path).join(', ')}`
      : '';

    const nextMsgs: AssistantMsg[] = allowLocalFallback
      ? assistantMsgs
      : [...assistantMsgs, { role: 'user', content: clean }];
    if (!allowLocalFallback) setAssistantMsgs(nextMsgs);

    try {
      if (!navigator.onLine && (routingMode === 'offline' || routingMode === 'auto')) {
        const localModelName =
          model.toLowerCase().startsWith('ollama:')
            ? model.replace(/^ollama:/i, '')
            : activeLocalModel || localModels[0]?.name;
        if (!localModelName) {
          throw new Error('You are offline and no local Ollama model is selected.');
        }
        let reply = '';
        await streamBrowserLocalChat({
          baseUrl: localGatewayUrl,
          bearerToken: localGatewayToken,
          model: localModelName,
          systemInstruction: `You are an expert senior software engineer inside the Firdavs AI Coding workspace. Provide clean, accurate code and concise explanations.\n\n${fileContext}`,
          messages: nextMsgs,
          onToken: (chunk) => {
            reply += chunk;
            setStreaming(reply);
          },
        });
        if (reply) setAssistantMsgs((prev) => [...prev, { role: 'assistant', content: reply }]);
        return;
      }

      const res = await authFetch('/api/ai/coding', {
        method: 'POST',
        body: JSON.stringify({
          model,
          routingMode,
          allowLocalFallback,
          systemInstruction: `You are an expert senior software engineer inside the Firdavs AI Coding workspace. Provide clean, accurate code and concise explanations.\n\n${fileContext}`,
          messages: nextMsgs,
          overrides: providerOverrides.coding || [],
        }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error || 'Coding request failed.');
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('Stream unavailable.');
      const decoder = new TextDecoder();
      let buffer = '';
      let reply = '';
      let usedProvider = 'Google Gemini';
      let usedModel = model;
      let latencyMs = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';
        for (const block of events) {
          let ev = 'message';
          let dataStr = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            if (line.startsWith('data:')) dataStr = line.slice(5).trim();
          }
          if (!dataStr) continue;
          const payload = JSON.parse(dataStr) as {
            text?: string;
            provider?: string;
            model?: string;
            localModel?: string;
            capabilityNotice?: string;
            latencyMs?: number;
            error?: string;
          };
          if (ev === 'meta') {
            usedProvider = payload.provider || usedProvider;
            usedModel = payload.model || usedModel;
          } else if (ev === 'token' && payload.text) {
            reply += payload.text;
            setStreaming(reply);
          } else if (ev === 'done') {
            latencyMs = payload.latencyMs || 0;
          } else if (ev === 'fallback_offer') {
            setFallbackOffer({
              error: payload.error || 'Cloud coding providers unavailable.',
              localModel: payload.localModel || 'local Ollama',
              capabilityNotice: payload.capabilityNotice,
              instruction: clean,
            });
            return;
          } else if (ev === 'error') {
            throw new Error(payload.error || 'Coding assistant failed.');
          }
        }
      }

      if (reply) {
        setAssistantMsgs((prev) => [...prev, { role: 'assistant', content: reply }]);
        await logUsageEvent({
          capability: 'coding',
          provider: usedProvider,
          model: usedModel,
          status: 'success',
          latencyMs,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Coding assistant failed.';
      setAssistantMsgs((prev) => [...prev, { role: 'assistant', content: `Error: ${msg}` }]);
    } finally {
      setBusy(false);
      setStreaming('');
    }
  };

  useEffect(() => {
    const state = location.state as { seedPrompt?: string } | null;
    if (state?.seedPrompt && !promptSeededRef.current && files.length > 0) {
      promptSeededRef.current = true;
      void askAssistant(state.seedPrompt);
    }
  }, [files.length, location.state]);

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFileName.trim()) return;
    const p = newFileName.trim();
    const ext = p.split('.').pop() || 'ts';
    try {
      const created = await addDoc(collection(db, 'codingFiles'), {
        ownerId: user.uid,
        path: p.slice(0, 230),
        language: ext.slice(0, 38),
        content: '// New file\n',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setSelectedId(created.id);
      setNewFileName('');
      setAddingFile(false);
      pushToast('File created', p, 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'codingFiles');
    }
  };

  const applyFirstCodeBlock = (markdownText: string) => {
    const match = markdownText.match(/```[\w-]*\n([\s\S]*?)```/);
    if (match && match[1]) {
      const code = match[1].trimEnd();
      setEditorText(code);
      void saveCurrentFile(code);
      pushToast('Applied code block', activeFile?.path, 'success');
    }
  };

  const exportFile = () => {
    if (!activeFile) return;
    const blob = new Blob([editorText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.path.split('/').pop() || 'code.txt';
    a.click();
    URL.revokeObjectURL(url);
    pushToast('Exported file', activeFile.path);
  };

  const lines = editorText.split('\n');

  return (
    <div className="enter flex flex-col lg:grid lg:grid-cols-[200px_1fr_340px] gap-4 lg:h-[calc(100vh-8rem)] min-h-[540px]">
      {/* File Explorer */}
      <aside className="bg-surface border border-line rounded-2xl shadow-soft p-2.5 flex flex-col overflow-auto max-h-48 lg:max-h-none">
        <div className="flex items-center justify-between px-2 py-2">
          <span className="text-[12px] font-bold text-mute truncate">Project files</span>
          <button
            type="button"
            onClick={() => setAddingFile((v) => !v)}
            aria-label="New file"
            className="text-mute hover:text-brand cursor-pointer"
          >
            <Icon n="plus" s={15} />
          </button>
        </div>

        {addingFile && (
          <form onSubmit={(e) => void handleCreateFile(e)} className="px-2 pb-2 flex gap-1.5">
            <input
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              placeholder="src/utils.ts"
              className="field h-8 px-2 text-xs flex-1 min-w-0 text-ink"
            />
            <button type="submit" className="text-xs font-bold text-brand">
              Add
            </button>
          </form>
        )}

        <div className="flex flex-col gap-0.5">
          {files.map((f) => {
            const active = activeFile?.id === f.id;
            return (
              <div
                key={f.id}
                className={`group flex items-center gap-1 rounded-lg pr-1 ${
                  active ? 'bg-soft text-brand font-semibold' : 'text-mute hover:bg-soft hover:text-ink'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedId(f.id)}
                  className="flex-1 text-left px-2.5 py-2 text-[13px] truncate cursor-pointer"
                >
                  {f.path}
                </button>
                {files.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Delete ${f.path}`}
                    onClick={() =>
                      void deleteDoc(doc(db, 'codingFiles', f.id)).catch((err) =>
                        handleFirestoreError(err, OperationType.DELETE, `codingFiles/${f.id}`),
                      )
                    }
                    className="opacity-75 md:opacity-0 md:group-hover:opacity-100 p-1 text-mute hover:text-red-600 cursor-pointer"
                  >
                    <Icon n="trash" s={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </aside>

      {/* Focused Code Editor */}
      <div className="bg-[#141428] rounded-2xl border border-[#262642] shadow-soft overflow-hidden flex flex-col min-h-[300px] lg:min-h-0">
        <div className="px-3 sm:px-4 min-h-11 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#262642] text-[13px] text-[#9A9BB5]">
          <div className="flex items-center gap-2 truncate">
            <span className="w-2.5 h-2.5 rounded-full bg-brand shrink-0" />
            <span className="truncate font-mono text-xs">{activeFile?.path || 'No file selected'}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (editingMode) {
                  void saveCurrentFile(editorText);
                  pushToast('File saved', activeFile?.path, 'success');
                }
                setEditingMode((e) => !e);
              }}
              className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-[#22223F] text-[#E6E6F6] hover:bg-[#2E2E54] cursor-pointer"
            >
              {editingMode ? 'Save' : 'Edit'}
            </button>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(editorText);
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              }}
              className="text-xs font-semibold hover:text-white flex items-center gap-1 cursor-pointer"
            >
              <Icon n={copied ? 'check' : 'copy'} s={13} />
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={exportFile}
              className="text-xs font-semibold hover:text-white flex items-center gap-1 cursor-pointer"
            >
              <Icon n="download" s={13} />
              Export
            </button>
          </div>
        </div>

        {editingMode ? (
          <textarea
            value={editorText}
            onChange={(e) => setEditorText(e.target.value)}
            onBlur={() => void saveCurrentFile(editorText)}
            spellCheck={false}
            className="flex-1 p-5 bg-transparent text-[13.5px] leading-7 text-[#E6E6F6] font-mono outline-none resize-none"
          />
        ) : (
          <pre className="p-5 text-[13.5px] leading-7 text-[#E6E6F6] font-mono overflow-auto flex-1">
            {lines.map((l, i) => (
              <div key={i} className="flex gap-5">
                <span className="w-5 text-right text-[#5E5F82] select-none tabular-nums">
                  {i + 1}
                </span>
                <span className="whitespace-pre">{l}</span>
              </div>
            ))}
          </pre>
        )}
      </div>

      {/* Coding Assistant Panel */}
      <aside className="bg-surface border border-line rounded-2xl shadow-soft flex flex-col overflow-hidden min-h-[380px] lg:min-h-0">
        <div className="px-3 sm:px-4 min-h-11 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-line font-display font-bold text-[14px]">
          <div className="flex items-center gap-2">
            <Icon n="code" s={16} className="text-brand" />
            Assistant
          </div>
          <div className="flex gap-1">
            {['Explain', 'Debug', 'Improve'].map((act) => (
              <button
                key={act}
                type="button"
                disabled={busy}
                onClick={() =>
                  void askAssistant(`${act} the active file (${activeFile?.path || 'code'})`)
                }
                className="text-[11px] font-semibold px-2 py-1 rounded-md bg-soft text-brand hover:brightness-95 cursor-pointer"
              >
                {act}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 p-4 flex flex-col gap-3 overflow-auto text-sm">
          {assistantMsgs.map((m, i) => (
            <div key={i} className="flex flex-col gap-1">
              <div
                className={
                  m.role === 'user'
                    ? 'self-end grad text-white rounded-2xl rounded-br-md p-3 leading-relaxed max-w-[92%]'
                    : 'bg-soft rounded-2xl rounded-tl-md p-3 leading-relaxed'
                }
              >
                {m.role === 'assistant' ? <MarkdownView content={m.content} /> : m.content}
              </div>
              {m.role === 'assistant' && m.content.includes('```') && (
                <button
                  type="button"
                  onClick={() => applyFirstCodeBlock(m.content)}
                  className="self-start text-[11px] font-bold text-brand hover:underline px-1 cursor-pointer"
                >
                  Apply code to {activeFile?.path}
                </button>
              )}
            </div>
          ))}
          {busy && streaming && (
            <div className="bg-soft rounded-2xl rounded-tl-md p-3 leading-relaxed">
              <MarkdownView content={streaming} />
            </div>
          )}
          {busy && !streaming && <div className="shimmer h-12 rounded-2xl" />}
          {fallbackOffer && (
            <div className="p-3 rounded-xl bg-soft border border-brand/30 text-xs flex flex-col gap-2">
              <div className="font-bold text-brand">Retry offline with Ollama ({fallbackOffer.localModel})?</div>
              <div className="text-mute">{fallbackOffer.capabilityNotice || fallbackOffer.error}</div>
              <button
                type="button"
                onClick={() => {
                  const inst = fallbackOffer.instruction;
                  setFallbackOffer(null);
                  void askAssistant(inst, true);
                }}
                className="grad text-white text-xs font-bold px-3 py-1.5 rounded-lg self-start cursor-pointer"
              >
                Use Local Ollama
              </button>
            </div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askAssistant(prompt);
          }}
          className="p-3 border-t border-line flex gap-2"
        >
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Generate or ask about code…"
            className="field flex-1 h-10 px-3 text-sm text-ink placeholder:text-mute min-w-0"
          />
          <button
            type="submit"
            disabled={!prompt.trim() || busy}
            aria-label="Send coding prompt"
            className="grad text-white w-10 h-10 rounded-xl grid place-items-center disabled:opacity-40 cursor-pointer"
          >
            <Icon n="send" s={15} />
          </button>
        </form>
      </aside>
    </div>
  );
};
