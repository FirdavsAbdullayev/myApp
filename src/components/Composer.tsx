import React, { useRef, useState } from 'react';
import { HEADER_CHAT_MODELS } from '../shared/catalog.ts';
import { Icon } from './Icons.tsx';

export interface ComposerAttachment {
  name: string;
  mimeType: string;
  base64Data?: string;
  textContent?: string;
}

interface ComposerProps {
  v: string;
  set: (next: string) => void;
  onSend: () => void;
  onStop?: () => void;
  busy?: boolean;
  ph: string;
  big?: boolean;
  model: string;
  setModel: (next: string) => void;
  models?: string[];
  tabs?: string[];
  tab?: number;
  setTab?: (next: number) => void;
  attachments?: ComposerAttachment[];
  onAttach?: (files: ComposerAttachment[]) => void;
  onRemoveAttachment?: (idx: number) => void;
  allowAttachments?: boolean;
  disabledSend?: boolean;
}

export const Composer: React.FC<ComposerProps> = ({
  v,
  set,
  onSend,
  onStop,
  busy = false,
  ph,
  big = false,
  model,
  setModel,
  models = HEADER_CHAT_MODELS,
  tabs,
  tab = 0,
  setTab,
  attachments = [],
  onAttach,
  onRemoveAttachment,
  allowAttachments = true,
  disabledSend = false,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [listening, setListening] = useState(false);

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!busy && !disabledSend && (v.trim() || attachments.length > 0)) {
        onSend();
      }
    }
  };

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, 5);
    if (!files.length || !onAttach) return;

    const loaded: ComposerAttachment[] = [];
    for (const file of files) {
      const mimeType = file.type || 'application/octet-stream';
      if (mimeType.startsWith('image/') || mimeType === 'application/pdf' || mimeType.startsWith('audio/')) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 1) {
          bin += String.fromCharCode(bytes[i]);
        }
        loaded.push({ name: file.name, mimeType, base64Data: btoa(bin) });
      } else {
        const textContent = await file.text();
        loaded.push({ name: file.name, mimeType: 'text/plain', textContent });
      }
    }
    onAttach(loaded);
    e.target.value = '';
  };

  const toggleVoiceDictation = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;

    if (!SpeechRec) return;
    if (listening) {
      setListening(false);
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
      const transcript = ev.results[0]?.[0]?.transcript || '';
      if (transcript) {
        set(v ? `${v} ${transcript}` : transcript);
      }
      setListening(false);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    setListening(true);
    rec.start();
  };

  const canSend = !busy && !disabledSend && (Boolean(v.trim()) || attachments.length > 0);

  return (
    <div className="bg-surface border border-line rounded-2xl shadow-soft p-4 transition focus-within:border-brand focus-within:shadow-[0_0_0_3px_rgba(104,103,232,0.12)]">
      {tabs && setTab && (
        <div className="flex flex-wrap gap-1 mb-3 p-1 bg-soft rounded-xl w-fit max-w-full overflow-x-auto">
          {tabs.map((label, i) => (
            <button
              key={label}
              type="button"
              onClick={() => setTab(i)}
              className={`px-3 py-1.5 rounded-lg text-[13px] font-semibold transition whitespace-nowrap cursor-pointer ${
                tab === i ? 'bg-surface text-brand shadow-soft' : 'text-mute hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-3">
          {attachments.map((att, idx) => (
            <span
              key={`${att.name}-${idx}`}
              className="inline-flex items-center gap-2 px-3 py-1 rounded-lg bg-soft text-brand text-xs font-semibold"
            >
              <span className="truncate max-w-[160px]">{att.name}</span>
              {onRemoveAttachment && (
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(idx)}
                  aria-label={`Remove ${att.name}`}
                  className="hover:text-ink"
                >
                  <Icon n="close" s={12} />
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <textarea
        value={v}
        onChange={(e) => set(e.target.value)}
        onKeyDown={onKey}
        rows={big ? 3 : 2}
        placeholder={ph}
        className="w-full resize-none bg-transparent outline-none text-[15px] leading-relaxed text-ink placeholder:text-mute min-h-[50px]"
      />

      <div className="flex flex-wrap items-center gap-2 mt-2 pt-2 border-t border-line/60">
        {allowAttachments && (
          <>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/*,audio/*,.pdf,.txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.css,.html"
              onChange={(e) => void handleFiles(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="iconbtn"
              aria-label="Attach file"
              title="Attach file or image"
            >
              <Icon n="clip" s={16} />
            </button>
          </>
        )}

        <button
          type="button"
          onClick={toggleVoiceDictation}
          className={`iconbtn ${listening ? '!text-brand !border-brand' : ''}`}
          aria-label="Voice input"
          title={listening ? 'Listening…' : 'Voice input'}
        >
          <Icon n="mic" s={16} />
        </button>

        <select
          className="sel ml-0.5 flex-1 min-w-[120px] max-w-[165px] sm:max-w-[205px] truncate"
          value={model}
          onChange={(e) => setModel(e.target.value)}
          aria-label="Model"
        >
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>

        {busy && onStop ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop generation"
            title="Stop generation"
            className="ml-auto w-9 h-9 rounded-xl grid place-items-center bg-ink text-surface transition hover:opacity-90 cursor-pointer"
          >
            <Icon n="stop" s={15} />
          </button>
        ) : (
          <button
            type="button"
            onClick={onSend}
            disabled={!canSend}
            aria-label="Send"
            className="grad glow ml-auto w-9 h-9 rounded-xl grid place-items-center text-white transition enabled:hover:brightness-110 enabled:active:scale-95 disabled:opacity-40 disabled:shadow-none cursor-pointer"
          >
            <Icon n="send" s={16} />
          </button>
        )}
      </div>
    </div>
  );
};
