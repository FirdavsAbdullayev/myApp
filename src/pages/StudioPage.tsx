import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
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
import { logUsageEvent } from '../lib/usageLogger.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Composer } from '../components/Composer.tsx';
import { Icon } from '../components/Icons.tsx';
import { EmptyState, ErrorBanner, Modal, SegmentedTabs } from '../components/ui.tsx';

type StudioTab = 'image' | 'video' | 'audio';

interface StudioCreation {
  id: string;
  type: StudioTab;
  subMode: string;
  prompt: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  mediaUrl: string;
  aspectRatio: string;
  style: string;
  duration: string;
  voice: string;
  speed: string;
  transcript?: string;
  provider: string;
  model: string;
  jobId?: string;
  errorMessage?: string;
}

const RATIOS = ['1:1', '16:9', '9:16', '4:3'];
const VIDEO_RATIOS = ['16:9', '9:16', '1:1'];
const STYLES = ['Photoreal', 'Cinematic', 'Illustration', '3D'];
const DURATIONS = ['5s', '10s', '15s'];
const VOICES = ['Aziza', 'Daniel', 'Mia'];
const SPEEDS = ['0.75×', '1×', '1.25×'];

const IMAGE_MODELS = ['Gemini Flash Image', 'Flux Pro 1.1', 'GPT Image 1'];
const VIDEO_MODELS = ['Veo / Gemini Omni', 'Replicate Video', 'Runway Gen 4'];
const AUDIO_MODELS = ['Gemini 3.8 TTS', 'ElevenLabs v3', 'OpenAI Audio'];

export const StudioPage: React.FC<{ user: User }> = ({ user }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const rawTab = searchParams.get('tab');
  const activeTab: StudioTab =
    rawTab === 'video' || rawTab === 'audio' ? rawTab : 'image';

  const {
    routingMode,
    providerOverrides,
    activeVideoJobs,
    upsertVideoJob,
    favoriteIds,
    toggleFavoriteId,
    pushToast,
  } = useAppStore();

  const [creations, setCreations] = useState<StudioCreation[]>([]);
  const [onlyFavorites, setOnlyFavorites] = useState(false);

  // Image state
  const [imgSubTab, setImgSubTab] = useState(0);
  const [imgRatioIdx, setImgRatioIdx] = useState(0);
  const [imgStyleIdx, setImgStyleIdx] = useState(0);
  const [imgModel, setImgModel] = useState(IMAGE_MODELS[0]);
  const [imgPrompt, setImgPrompt] = useState('');
  const [imgBusy, setImgBusy] = useState(false);
  const [refImage, setRefImage] = useState<{
    name: string;
    base64: string;
    mimeType: string;
    preview: string;
  } | null>(null);
  const [lightbox, setLightbox] = useState<StudioCreation | null>(null);
  const refInput = useRef<HTMLInputElement>(null);

  // Video state
  const [vidSubTab, setVidSubTab] = useState(0);
  const [vidDurIdx, setVidDurIdx] = useState(0);
  const [vidRatioIdx, setVidRatioIdx] = useState(0);
  const [vidModel, setVidModel] = useState(VIDEO_MODELS[0]);
  const [vidPrompt, setVidPrompt] = useState('');
  const [vidBusy, setVidBusy] = useState(false);
  const [frameImage, setFrameImage] = useState<{
    name: string;
    base64: string;
    mimeType: string;
    preview: string;
  } | null>(null);
  const frameInput = useRef<HTMLInputElement>(null);

  // Audio state
  const [audSubTab, setAudSubTab] = useState(0);
  const [voiceIdx, setVoiceIdx] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [audModel, setAudModel] = useState(AUDIO_MODELS[0]);
  const [audPrompt, setAudPrompt] = useState('');
  const [audBusy, setAudBusy] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioFileRef = useRef<HTMLInputElement>(null);

  const [error, setError] = useState('');

  // Seed prompt from Home universal composer if provided
  useEffect(() => {
    const state = location.state as { seedPrompt?: string } | null;
    if (state?.seedPrompt) {
      if (activeTab === 'video') setVidPrompt(state.seedPrompt);
      else if (activeTab === 'audio') setAudPrompt(state.seedPrompt);
      else setImgPrompt(state.seedPrompt);
    }
  }, [activeTab, location.state]);

  // Firestore real-time studio creations listener
  useEffect(() => {
    const q = query(
      collection(db, 'creations'),
      where('ownerId', '==', user.uid),
      limit(180),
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
              type: (data.type as StudioTab) || 'image',
              subMode: String(data.subMode || ''),
              prompt: String(data.prompt || ''),
              status: (data.status as StudioCreation['status']) || 'completed',
              mediaUrl: String(data.mediaUrl || ''),
              aspectRatio: String(data.aspectRatio || '1:1'),
              style: String(data.style || 'Photoreal'),
              duration: String(data.duration || '5s'),
              voice: String(data.voice || 'Aziza'),
              speed: String(data.speed || '1×'),
              transcript: String(data.transcript || ''),
              provider: String(data.provider || ''),
              model: String(data.model || ''),
              jobId: String(data.jobId || ''),
              errorMessage: String(data.errorMessage || ''),
              createdMs: ts?.toMillis ? ts.toMillis() : Date.now(),
            };
          })
          .sort((a, b) => b.createdMs - a.createdMs)
          .map(({ createdMs: _ts, ...item }) => item);
        setCreations(rows);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'creations'),
    );
    return unsub;
  }, [user.uid]);

  const readFileBase64 = async (file: File) => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    const base64 = btoa(bin);
    const mimeType = file.type || 'image/png';
    return { name: file.name, base64, mimeType, preview: `data:${mimeType};base64,${base64}` };
  };

  const generateImage = async () => {
    if (!imgPrompt.trim() || imgBusy) return;
    const prompt = imgPrompt.trim();
    const aspectRatio = RATIOS[imgRatioIdx];
    const style = STYLES[imgStyleIdx];
    setImgPrompt('');
    setImgBusy(true);
    setError('');

    const preferredProviderId =
      imgModel === 'Flux Pro 1.1'
        ? 'replicate-image'
        : imgModel === 'GPT Image 1'
          ? 'openai-image'
          : 'gemini-image';

    let docId = '';
    try {
      const ref = await addDoc(collection(db, 'creations'), {
        ownerId: user.uid,
        type: 'image',
        subMode: imgSubTab === 1 ? 'image-to-image' : 'text-to-image',
        prompt: prompt.slice(0, 3900),
        model: imgModel.slice(0, 115),
        provider: 'Routing…',
        status: 'processing',
        aspectRatio,
        style,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      docId = ref.id;

      const res = await authFetch('/api/ai/image', {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          aspectRatio,
          style,
          referenceImageBase64: imgSubTab === 1 ? refImage?.base64 : undefined,
          referenceImageMimeType: imgSubTab === 1 ? refImage?.mimeType : undefined,
          preferredProviderId,
          overrides: providerOverrides.image || [],
          routingMode,
        }),
      });
      const data = (await res.json()) as {
        mediaUrl?: string;
        mimeType?: string;
        provider?: string;
        model?: string;
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok || !data.mediaUrl) {
        throw new Error(data.error || 'Image generation failed.');
      }

      await updateDoc(doc(db, 'creations', docId), {
        status: 'completed',
        mediaUrl: data.mediaUrl.slice(0, 1900),
        mimeType: (data.mimeType || 'image/png').slice(0, 90),
        provider: (data.provider || 'Router').slice(0, 75),
        model: (data.model || imgModel).slice(0, 115),
        updatedAt: serverTimestamp(),
      });

      await logUsageEvent({
        capability: 'image',
        provider: data.provider || 'Router',
        model: data.model || imgModel,
        status: 'success',
        latencyMs: data.latencyMs,
        estimatedCostUsd: 0.04,
      });
      pushToast('Image generated', prompt, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Image generation failed.';
      setError(msg);
      pushToast('Image failed', msg, 'error');
      if (docId) {
        await updateDoc(doc(db, 'creations', docId), {
          status: 'failed',
          errorMessage: msg.slice(0, 900),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      await logUsageEvent({
        capability: 'image',
        provider: preferredProviderId,
        model: imgModel,
        status: 'error',
        errorCode: msg.slice(0, 80),
      });
    } finally {
      setImgBusy(false);
    }
  };

  const generateVideo = async () => {
    if (!vidPrompt.trim() || vidBusy) return;
    const prompt = vidPrompt.trim();
    const duration = DURATIONS[vidDurIdx];
    const aspectRatio = VIDEO_RATIOS[vidRatioIdx];
    setVidPrompt('');
    setVidBusy(true);
    setError('');

    const preferredProviderId =
      vidModel === 'Replicate Video'
        ? 'replicate-video'
        : vidModel === 'Runway Gen 4'
          ? 'runway-video'
          : 'gemini-video';

    try {
      const res = await authFetch('/api/ai/video', {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          duration,
          aspectRatio,
          referenceImageBase64: vidSubTab === 1 ? frameImage?.base64 : undefined,
          referenceImageMimeType: vidSubTab === 1 ? frameImage?.mimeType : undefined,
          preferredProviderId,
          overrides: providerOverrides.video || [],
          routingMode,
        }),
      });
      const data = (await res.json()) as { jobId?: string; error?: string };
      if (!res.ok || !data.jobId) {
        throw new Error(data.error || 'Failed to queue video job.');
      }

      const ref = await addDoc(collection(db, 'creations'), {
        ownerId: user.uid,
        type: 'video',
        subMode: vidSubTab === 1 ? 'image-to-video' : 'text-to-video',
        prompt: prompt.slice(0, 3900),
        model: vidModel.slice(0, 115),
        provider: 'Queueing…',
        status: 'processing',
        duration,
        aspectRatio,
        jobId: data.jobId.slice(0, 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      upsertVideoJob({
        jobId: data.jobId,
        creationId: ref.id,
        prompt,
        status: 'processing',
        progress: 12,
      });
      pushToast('Video job queued', 'Rendering asynchronously in the background.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start video job.';
      setError(msg);
      pushToast('Video failed', msg, 'error');
    } finally {
      setVidBusy(false);
    }
  };

  const generateTts = async () => {
    if (!audPrompt.trim() || audBusy) return;
    const text = audPrompt.trim();
    const voice = VOICES[voiceIdx];
    const speed = SPEEDS[speedIdx];
    setAudPrompt('');
    setAudBusy(true);
    setError('');

    const preferredProviderId =
      audModel === 'ElevenLabs v3'
        ? 'elevenlabs-audio'
        : audModel === 'OpenAI Audio'
          ? 'openai-audio'
          : 'gemini-audio';

    let docId = '';
    try {
      const ref = await addDoc(collection(db, 'creations'), {
        ownerId: user.uid,
        type: 'audio',
        subMode: 'tts',
        prompt: text.slice(0, 3900),
        model: audModel.slice(0, 115),
        provider: 'Synthesizing…',
        status: 'processing',
        voice,
        speed,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      docId = ref.id;

      const res = await authFetch('/api/ai/audio/tts', {
        method: 'POST',
        body: JSON.stringify({
          text,
          voice,
          speed,
          preferredProviderId,
          overrides: providerOverrides.audio || [],
          routingMode,
        }),
      });
      const data = (await res.json()) as {
        mediaUrl?: string;
        mimeType?: string;
        provider?: string;
        model?: string;
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok || !data.mediaUrl) {
        throw new Error(data.error || 'Speech synthesis failed.');
      }

      await updateDoc(doc(db, 'creations', docId), {
        status: 'completed',
        mediaUrl: data.mediaUrl.slice(0, 1900),
        mimeType: (data.mimeType || 'audio/wav').slice(0, 90),
        provider: (data.provider || 'Google Gemini Audio').slice(0, 75),
        model: (data.model || audModel).slice(0, 115),
        updatedAt: serverTimestamp(),
      });

      await logUsageEvent({
        capability: 'audio',
        provider: data.provider || 'Google Gemini Audio',
        model: data.model || audModel,
        status: 'success',
        latencyMs: data.latencyMs,
      });
      pushToast('Audio ready', `${voice} voice synthesized`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Speech synthesis failed.';
      setError(msg);
      pushToast('Synthesis failed', msg, 'error');
      if (docId) {
        await updateDoc(doc(db, 'creations', docId), {
          status: 'failed',
          errorMessage: msg.slice(0, 900),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    } finally {
      setAudBusy(false);
    }
  };

  const transcribeBuffer = async (buf: ArrayBuffer, mimeType: string, label: string) => {
    setAudBusy(true);
    setError('');
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    const audioBase64 = btoa(bin);

    try {
      const res = await authFetch('/api/ai/audio/stt', {
        method: 'POST',
        body: JSON.stringify({
          audioBase64,
          mimeType,
          overrides: providerOverrides.audio || [],
          routingMode,
        }),
      });
      const data = (await res.json()) as {
        transcript?: string;
        provider?: string;
        model?: string;
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Transcription failed.');

      await addDoc(collection(db, 'creations'), {
        ownerId: user.uid,
        type: 'audio',
        subMode: 'stt',
        prompt: label.slice(0, 3900),
        transcript: (data.transcript || '').slice(0, 31000),
        model: (data.model || 'gemini-3.5-transcribe').slice(0, 115),
        provider: (data.provider || 'Google Gemini Audio').slice(0, 75),
        status: 'completed',
        voice: '',
        speed: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await logUsageEvent({
        capability: 'audio',
        provider: data.provider || 'Google Gemini Audio',
        model: data.model || 'gemini-3.5-transcribe',
        status: 'success',
        latencyMs: data.latencyMs,
      });
      pushToast('Transcription complete', label, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transcription failed.';
      setError(msg);
      pushToast('Transcription failed', msg, 'error');
    } finally {
      setAudBusy(false);
    }
  };

  const toggleRecording = async () => {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        void blob.arrayBuffer().then((buf) =>
          transcribeBuffer(buf, blob.type || 'audio/webm', 'Microphone recording'),
        );
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setError('Microphone access was denied or is unavailable.');
    }
  };

  const togglePlayback = (item: StudioCreation) => {
    if (!item.mediaUrl) return;
    if (playingId === item.id && audioElRef.current) {
      audioElRef.current.pause();
      setPlayingId(null);
      return;
    }
    if (audioElRef.current) audioElRef.current.pause();
    const audio = new Audio(item.mediaUrl);
    audioElRef.current = audio;
    audio.onended = () => setPlayingId(null);
    void audio.play();
    setPlayingId(item.id);
  };

  const deleteItem = (id: string) => {
    void deleteDoc(doc(db, 'creations', id)).catch((err) =>
      handleFirestoreError(err, OperationType.DELETE, `creations/${id}`),
    );
  };

  const visibleItems = creations
    .filter((c) => c.type === activeTab)
    .filter((c) => !onlyFavorites || favoriteIds.includes(`creation:${c.id}`));

  return (
    <div className="enter max-w-6xl mx-auto flex flex-col gap-6">
      {/* Studio Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          value={activeTab}
          onChange={(next) => {
            setError('');
            setSearchParams({ tab: next });
          }}
          items={[
            { id: 'image', label: 'AI Image', icon: 'image' },
            { id: 'video', label: 'AI Video', icon: 'video' },
            { id: 'audio', label: 'AI Audio', icon: 'audio' },
          ]}
        />

        <button
          type="button"
          aria-pressed={onlyFavorites}
          onClick={() => setOnlyFavorites((v) => !v)}
          className="chip flex items-center gap-1.5 cursor-pointer"
        >
          <Icon n="star" s={13} filled={onlyFavorites} />
          Favorites
        </button>
      </div>

      {/* Main Studio Grid */}
      <div className="grid xl:grid-cols-[270px_1fr] gap-7 items-start">
        {/* Controls Sidebar */}
        <aside className="bg-surface border border-line rounded-2xl p-5 shadow-soft flex flex-col gap-5">
          {activeTab === 'image' && (
            <>
              <p className="text-sm text-mute leading-relaxed">
                Generate studio-quality imagery or upload a reference frame to restyle.
              </p>

              <div>
                <div className="text-xs font-bold text-mute mb-2">Aspect ratio</div>
                <div className="flex flex-wrap gap-1.5">
                  {RATIOS.map((r, i) => (
                    <button
                      key={r}
                      type="button"
                      aria-pressed={imgRatioIdx === i}
                      onClick={() => setImgRatioIdx(i)}
                      className="chip cursor-pointer"
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-bold text-mute mb-2">Visual style</div>
                <div className="flex flex-wrap gap-1.5">
                  {STYLES.map((s, i) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={imgStyleIdx === i}
                      onClick={() => setImgStyleIdx(i)}
                      className="chip cursor-pointer"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              {imgSubTab === 1 && (
                <div>
                  <div className="text-xs font-bold text-mute mb-2">Reference image</div>
                  <input
                    ref={refInput}
                    type="file"
                    accept="image/*"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setRefImage(await readFileBase64(f));
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                  {refImage ? (
                    <div className="rounded-xl overflow-hidden border border-line bg-bg">
                      <img src={refImage.preview} alt={refImage.name} className="w-full aspect-[4/3] object-cover" />
                      <div className="p-2 flex items-center justify-between text-xs">
                        <span className="truncate font-semibold">{refImage.name}</span>
                        <button
                          type="button"
                          onClick={() => setRefImage(null)}
                          className="text-mute hover:text-red-600 font-semibold"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => refInput.current?.click()}
                      className="w-full py-5 rounded-xl border border-dashed border-line hover:border-brand text-xs font-semibold text-mute hover:text-brand transition cursor-pointer"
                    >
                      Upload source image
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {activeTab === 'video' && (
            <>
              <p className="text-sm text-mute leading-relaxed">
                Generate cinematic clips in the background while continuing to work across tabs.
              </p>

              <div>
                <div className="text-xs font-bold text-mute mb-2">Duration</div>
                <div className="flex flex-wrap gap-1.5">
                  {DURATIONS.map((d, i) => (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={vidDurIdx === i}
                      onClick={() => setVidDurIdx(i)}
                      className="chip cursor-pointer"
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-bold text-mute mb-2">Aspect ratio</div>
                <div className="flex flex-wrap gap-1.5">
                  {VIDEO_RATIOS.map((r, i) => (
                    <button
                      key={r}
                      type="button"
                      aria-pressed={vidRatioIdx === i}
                      onClick={() => setVidRatioIdx(i)}
                      className="chip cursor-pointer"
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              {vidSubTab === 1 && (
                <div>
                  <div className="text-xs font-bold text-mute mb-2">Starting frame</div>
                  <input
                    ref={frameInput}
                    type="file"
                    accept="image/*"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setFrameImage(await readFileBase64(f));
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                  {frameImage ? (
                    <div className="rounded-xl overflow-hidden border border-line bg-bg">
                      <img src={frameImage.preview} alt={frameImage.name} className="w-full aspect-video object-cover" />
                      <div className="p-2 flex items-center justify-between text-xs">
                        <span className="truncate font-semibold">{frameImage.name}</span>
                        <button
                          type="button"
                          onClick={() => setFrameImage(null)}
                          className="text-mute hover:text-red-600 font-semibold"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => frameInput.current?.click()}
                      className="w-full py-5 rounded-xl border border-dashed border-line hover:border-brand text-xs font-semibold text-mute hover:text-brand transition cursor-pointer"
                    >
                      Upload starting frame
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {activeTab === 'audio' && (
            <>
              <p className="text-sm text-mute leading-relaxed">
                Synthesize expressive studio voiceovers or transcribe uploaded and recorded audio.
              </p>

              {audSubTab === 0 ? (
                <>
                  <div>
                    <div className="text-xs font-bold text-mute mb-2">Voice</div>
                    <div className="flex flex-wrap gap-1.5">
                      {VOICES.map((vc, i) => (
                        <button
                          key={vc}
                          type="button"
                          aria-pressed={voiceIdx === i}
                          onClick={() => setVoiceIdx(i)}
                          className="chip cursor-pointer"
                        >
                          {vc}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-bold text-mute mb-2">Speed</div>
                    <div className="flex flex-wrap gap-1.5">
                      {SPEEDS.map((sp, i) => (
                        <button
                          key={sp}
                          type="button"
                          aria-pressed={speedIdx === i}
                          onClick={() => setSpeedIdx(i)}
                          className="chip cursor-pointer"
                        >
                          {sp}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <div className="text-xs font-bold text-mute">Capture audio</div>
                  <button
                    type="button"
                    disabled={audBusy}
                    onClick={() => void toggleRecording()}
                    className={`py-2.5 px-4 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer ${
                      recording ? 'bg-red-600 text-white' : 'grad glow text-white'
                    }`}
                  >
                    <Icon n="mic" s={15} />
                    {recording ? 'Stop & transcribe' : 'Record microphone'}
                  </button>
                  <input
                    ref={audioFileRef}
                    type="file"
                    accept="audio/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        void f.arrayBuffer().then((buf) =>
                          transcribeBuffer(buf, f.type || 'audio/mpeg', f.name),
                        );
                      }
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={audBusy}
                    onClick={() => audioFileRef.current?.click()}
                    className="chip py-2 text-center cursor-pointer"
                  >
                    Upload audio file
                  </button>
                </div>
              )}
            </>
          )}
        </aside>

        {/* Prompt + Gallery Column */}
        <div className="min-w-0 flex flex-col gap-6">
          {activeTab === 'image' && (
            <Composer
              v={imgPrompt}
              set={setImgPrompt}
              onSend={() => void generateImage()}
              busy={imgBusy}
              big
              ph={
                imgSubTab === 1
                  ? 'Describe how you want to transform the uploaded image…'
                  : 'Describe the image you want to create…'
              }
              model={imgModel}
              setModel={setImgModel}
              models={IMAGE_MODELS}
              tabs={['Text to image', 'Image to image']}
              tab={imgSubTab}
              setTab={setImgSubTab}
              allowAttachments={false}
            />
          )}

          {activeTab === 'video' && (
            <Composer
              v={vidPrompt}
              set={setVidPrompt}
              onSend={() => void generateVideo()}
              busy={vidBusy}
              big
              ph={
                vidSubTab === 1
                  ? 'Describe how the uploaded frame should animate…'
                  : 'Describe the scene and camera movement…'
              }
              model={vidModel}
              setModel={setVidModel}
              models={VIDEO_MODELS}
              tabs={['Text to video', 'Image to video']}
              tab={vidSubTab}
              setTab={setVidSubTab}
              allowAttachments={false}
            />
          )}

          {activeTab === 'audio' && (
            <Composer
              v={audPrompt}
              set={setAudPrompt}
              onSend={() => void (audSubTab === 0 ? generateTts() : toggleRecording())}
              busy={audBusy}
              big
              ph={
                audSubTab === 0
                  ? 'Type the text to convert into speech…'
                  : 'Use Record microphone or Upload audio file on the left to transcribe…'
              }
              model={audModel}
              setModel={setAudModel}
              models={AUDIO_MODELS}
              tabs={['Text to speech', 'Speech to text']}
              tab={audSubTab}
              setTab={setAudSubTab}
              allowAttachments={false}
              disabledSend={audSubTab === 1}
            />
          )}

          <ErrorBanner message={error} onDismiss={() => setError('')} />

          {visibleItems.length === 0 ? (
            <EmptyState
              icon={activeTab === 'video' ? 'video' : activeTab === 'audio' ? 'audio' : 'image'}
              title={onlyFavorites ? `No favorite ${activeTab}s yet` : `No ${activeTab} creations yet`}
              description={
                onlyFavorites
                  ? 'Star any completed creation to keep it pinned here.'
                  : `Describe what you want to create above and your ${activeTab} library will appear here.`
              }
            />
          ) : activeTab === 'image' ? (
            <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
              {visibleItems.map((item) => {
                const isFav = favoriteIds.includes(`creation:${item.id}`);
                return (
                  <figure
                    key={item.id}
                    className="enter group rounded-2xl overflow-hidden bg-surface border border-line shadow-soft flex flex-col"
                  >
                    <div className="aspect-[4/3] relative bg-soft overflow-hidden">
                      {item.status === 'processing' || item.status === 'pending' ? (
                        <div className="shimmer absolute inset-0" />
                      ) : item.status === 'failed' ? (
                        <div className="p-4 h-full flex flex-col items-center justify-center text-center text-xs text-red-600">
                          <span className="font-bold mb-1">Generation failed</span>
                          <span className="line-clamp-3 text-mute">{item.errorMessage}</span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setLightbox(item)}
                          className="w-full h-full block cursor-pointer"
                        >
                          <img
                            src={item.mediaUrl}
                            alt={item.prompt}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover transition duration-300 group-hover:scale-[1.03]"
                          />
                        </button>
                      )}
                    </div>

                    <figcaption className="px-3.5 py-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold truncate">
                          {item.status === 'processing' ? 'Generating…' : item.prompt}
                        </div>
                        <div className="text-[11px] text-mute truncate">
                          {item.aspectRatio} · {item.provider || item.style}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          aria-label={isFav ? 'Unstar creation' : 'Star creation'}
                          onClick={() => toggleFavoriteId(`creation:${item.id}`)}
                          className={`p-1.5 transition cursor-pointer ${
                            isFav ? 'text-brand' : 'text-mute hover:text-brand'
                          }`}
                        >
                          <Icon n="star" s={14} filled={isFav} />
                        </button>
                        {item.status === 'completed' && item.mediaUrl && (
                          <a
                            href={item.mediaUrl}
                            download={`firdavs-ai-${item.id.slice(0, 6)}.png`}
                            aria-label="Download image"
                            className="p-1.5 text-mute hover:text-brand"
                          >
                            <Icon n="download" s={14} />
                          </a>
                        )}
                        <button
                          type="button"
                          aria-label="Delete image"
                          onClick={() => deleteItem(item.id)}
                          className="p-1.5 text-mute hover:text-red-600 cursor-pointer"
                        >
                          <Icon n="trash" s={14} />
                        </button>
                      </div>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          ) : activeTab === 'video' ? (
            <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
              {visibleItems.map((item) => {
                const liveJob = activeVideoJobs.find((j) => j.jobId === item.jobId);
                const isFav = favoriteIds.includes(`creation:${item.id}`);
                return (
                  <figure
                    key={item.id}
                    className="enter rounded-2xl overflow-hidden bg-surface border border-line shadow-soft flex flex-col"
                  >
                    <div className="aspect-video relative bg-soft grid place-items-center">
                      {item.status === 'processing' || item.status === 'pending' ? (
                        <div className="absolute inset-0 shimmer flex flex-col items-center justify-center p-4 text-center">
                          <div className="font-bold text-sm text-brand tabular-nums">
                            Generating video{liveJob ? ` · ${liveJob.progress}%` : '…'}
                          </div>
                          <div className="text-xs text-mute mt-1">
                            Running asynchronously in background
                          </div>
                        </div>
                      ) : item.status === 'failed' ? (
                        <div className="p-4 text-center text-xs text-red-600">
                          <div className="font-bold mb-1">Video job failed</div>
                          <div className="text-mute">{item.errorMessage}</div>
                        </div>
                      ) : (
                        <video
                          src={item.mediaUrl}
                          controls
                          playsInline
                          className="w-full h-full object-cover bg-black"
                        />
                      )}
                    </div>
                    <figcaption className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold truncate">{item.prompt}</div>
                        <div className="text-[11px] text-mute">
                          {item.duration} · {item.aspectRatio} · {item.provider}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          aria-label={isFav ? 'Unstar video' : 'Star video'}
                          onClick={() => toggleFavoriteId(`creation:${item.id}`)}
                          className={`p-1.5 transition cursor-pointer ${
                            isFav ? 'text-brand' : 'text-mute hover:text-brand'
                          }`}
                        >
                          <Icon n="star" s={14} filled={isFav} />
                        </button>
                        {item.status === 'completed' && item.mediaUrl && (
                          <a
                            href={item.mediaUrl}
                            download={`firdavs-ai-${item.id.slice(0, 6)}.mp4`}
                            aria-label="Download video"
                            className="p-1.5 text-mute hover:text-brand"
                          >
                            <Icon n="download" s={14} />
                          </a>
                        )}
                        <button
                          type="button"
                          aria-label="Delete video"
                          onClick={() => deleteItem(item.id)}
                          className="p-1.5 text-mute hover:text-red-600 cursor-pointer"
                        >
                          <Icon n="trash" s={14} />
                        </button>
                      </div>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          ) : (
            <div className="grid gap-3 grid-cols-1">
              {visibleItems.map((x) => {
                const isFav = favoriteIds.includes(`creation:${x.id}`);
                return (
                  <div
                    key={x.id}
                    className="enter flex flex-col gap-3 p-4 rounded-2xl bg-surface border border-line shadow-soft"
                  >
                    <div className="flex items-center gap-4">
                      {x.subMode === 'tts' ? (
                        <button
                          type="button"
                          disabled={x.status !== 'completed'}
                          onClick={() => togglePlayback(x)}
                          aria-label={playingId === x.id ? 'Pause' : 'Play'}
                          className="grad w-11 h-11 rounded-full grid place-items-center text-white shrink-0 disabled:opacity-40 cursor-pointer"
                        >
                          <Icon n={playingId === x.id ? 'pause' : 'play'} s={16} />
                        </button>
                      ) : (
                        <div className="bg-soft text-brand w-11 h-11 rounded-full grid place-items-center shrink-0">
                          <Icon n="mic" s={16} />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-sm truncate">
                          {x.status === 'processing' ? 'Synthesizing…' : x.prompt}
                        </div>
                        <div className="text-[11.5px] text-mute mt-0.5">
                          {x.subMode === 'tts' ? `${x.voice} · ${x.speed} · ` : 'Transcript · '}
                          {x.provider}
                        </div>
                        {x.subMode === 'tts' && (
                          <div className="flex items-end gap-[3px] h-5 mt-2">
                            {Array.from({ length: 34 }).map((_, i) => (
                              <span
                                key={i}
                                className="w-[3px] rounded-full bg-brand/60"
                                style={{
                                  height: `${30 + ((i * 37) % 60)}%`,
                                  opacity: playingId === x.id ? 1 : 0.4,
                                }}
                              />
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          aria-label={isFav ? 'Unstar audio' : 'Star audio'}
                          onClick={() => toggleFavoriteId(`creation:${x.id}`)}
                          className={`p-2 transition cursor-pointer ${
                            isFav ? 'text-brand' : 'text-mute hover:text-brand'
                          }`}
                        >
                          <Icon n="star" s={15} filled={isFav} />
                        </button>
                        {x.mediaUrl && (
                          <a
                            href={x.mediaUrl}
                            download={`firdavs-ai-${x.id.slice(0, 6)}.wav`}
                            aria-label="Download audio"
                            className="p-2 text-mute hover:text-brand"
                          >
                            <Icon n="download" s={15} />
                          </a>
                        )}
                        <button
                          type="button"
                          aria-label="Delete audio"
                          onClick={() => deleteItem(x.id)}
                          className="p-2 text-mute hover:text-red-600 cursor-pointer"
                        >
                          <Icon n="trash" s={15} />
                        </button>
                      </div>
                    </div>

                    {x.transcript && (
                      <div className="p-3.5 rounded-xl bg-soft text-sm leading-relaxed">
                        {x.transcript}
                      </div>
                    )}
                    {x.status === 'failed' && x.errorMessage && (
                      <div className="text-xs text-red-600">{x.errorMessage}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Image Lightbox */}
      <Modal open={Boolean(lightbox)} onClose={() => setLightbox(null)} maxWidth="max-w-3xl">
        {lightbox && (
          <div>
            <img
              src={lightbox.mediaUrl}
              alt={lightbox.prompt}
              className="w-full max-h-[72vh] object-contain bg-black"
            />
            <div className="p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="font-bold text-sm truncate">{lightbox.prompt}</div>
                <div className="text-xs text-mute">
                  {lightbox.provider} · {lightbox.model}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={lightbox.mediaUrl}
                  download={`firdavs-ai-${lightbox.id.slice(0, 6)}.png`}
                  className="grad text-white text-xs font-bold px-4 py-2 rounded-xl"
                >
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="chip cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
