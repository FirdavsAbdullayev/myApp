import React, { useEffect, useState } from 'react';
import { updateProfile, type User } from 'firebase/auth';
import { doc, onSnapshot, serverTimestamp, updateDoc } from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  logOut,
  OperationType,
  sendResetPassword,
} from '../lib/firebase.ts';
import type { LanguageCode } from '../lib/i18n.ts';
import { useAppStore } from '../stores/useAppStore.ts';
import { Icon } from '../components/Icons.tsx';
import { PWAInstallButton, useOnlineStatus, usePWAInstall } from '../components/PWAControls.tsx';
import { Toggle } from '../components/Toggle.tsx';
import { Button, Card, ErrorBanner, SegmentedTabs } from '../components/ui.tsx';

type SettingsTab = 'profile' | 'appearance' | 'preferences' | 'application' | 'security';

export const SettingsPage: React.FC<{ user: User }> = ({ user }) => {
  const {
    dark,
    setDark,
    language,
    setLanguage,
    streamResponses,
    setStreamResponses,
    saveHistory,
    setSaveHistory,
    desktopNotifications,
    setDesktopNotifications,
    pushToast,
  } = useAppStore();

  const [tab, setTab] = useState<SettingsTab>('profile');
  const [name, setName] = useState(user.displayName || 'Firdavs');
  const [email, setEmail] = useState(user.email || '');
  const [error, setError] = useState('');
  const { isInstalled } = usePWAInstall();
  const isOnline = useOnlineStatus();

  useEffect(() => {
    const privRef = doc(db, 'users', user.uid, 'private', 'info');
    const unsub = onSnapshot(
      privRef,
      (snap) => {
        if (snap.exists() && snap.data().email) {
          setEmail(String(snap.data().email));
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${user.uid}/private/info`),
    );
    return unsub;
  }, [user.uid]);

  const saveProfile = async () => {
    setError('');
    try {
      const cleanName = name.trim() || 'Firdavs';
      await updateProfile(user, { displayName: cleanName });
      await updateDoc(doc(db, 'users', user.uid), {
        displayName: cleanName,
        updatedAt: serverTimestamp(),
      });
      pushToast('Profile saved', cleanName, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile.');
    }
  };

  const updatePref = async (
    patch: Partial<{
      theme: 'light' | 'dark';
      language: LanguageCode;
      streamResponses: boolean;
      saveHistory: boolean;
      desktopNotifications: boolean;
    }>,
  ) => {
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        ...patch,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
    }
  };

  return (
    <div className="enter max-w-3xl mx-auto flex flex-col gap-6">
      <SegmentedTabs
        value={tab}
        onChange={(v) => setTab(v as SettingsTab)}
        className="w-fit max-w-full overflow-x-auto"
        items={[
          { id: 'profile', label: 'Profile' },
          { id: 'appearance', label: 'Appearance & Language' },
          { id: 'preferences', label: 'Preferences' },
          { id: 'application', label: 'Application' },
          { id: 'security', label: 'Security & Account' },
        ]}
      />

      {tab === 'profile' && (
        <Card className="p-6 flex flex-col gap-5">
          <label className="flex flex-col gap-2">
            <span className="text-sm font-semibold">Display name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="field h-11 px-4 text-[15px] text-ink"
            />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-sm font-semibold">Email</span>
            <input
              value={email}
              disabled
              type="email"
              className="field h-11 px-4 text-[15px] text-mute"
            />
          </label>

          <ErrorBanner message={error} onDismiss={() => setError('')} />

          <div className="flex items-center gap-3 pt-1">
            <Button onClick={() => void saveProfile()}>Save profile</Button>
          </div>
        </Card>
      )}

      {tab === 'appearance' && (
        <Card className="p-6 flex flex-col gap-7">
          <div>
            <div className="text-sm font-semibold mb-3">Theme</div>
            <div className="grid grid-cols-2 gap-3 max-w-md">
              {(
                [
                  ['Light', false, 'sun'],
                  ['Dark', true, 'moon'],
                ] as const
              ).map(([label, val, ic]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={dark === val}
                  onClick={() => {
                    setDark(val);
                    void updatePref({ theme: val ? 'dark' : 'light' });
                  }}
                  className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
                    dark === val
                      ? 'border-brand bg-soft'
                      : 'border-line bg-surface hover:border-brand/40'
                  }`}
                >
                  <div className="text-brand mb-2.5">
                    <Icon n={ic} s={20} />
                  </div>
                  <div className="font-display font-bold text-sm">{label}</div>
                </button>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-2 max-w-md">
            <span className="text-sm font-semibold">Interface language</span>
            <select
              value={language}
              onChange={(e) => {
                const next = e.target.value as LanguageCode;
                setLanguage(next);
                void updatePref({ language: next });
                pushToast('Language updated', undefined, 'success');
              }}
              className="sel h-11 text-[15px]"
            >
              <option value="en">English</option>
              <option value="uz">O‘zbekcha</option>
              <option value="ru">Русский</option>
              <option value="tr">Türkçe</option>
            </select>
          </label>
        </Card>
      )}

      {tab === 'preferences' && (
        <Card className="px-6 py-2">
          <div className="flex items-center justify-between gap-6 py-4 border-b border-line">
            <div>
              <div className="font-semibold text-sm">Stream responses</div>
              <div className="text-[13px] text-mute mt-0.5">
                Show answers incrementally as they are generated.
              </div>
            </div>
            <Toggle
              on={streamResponses}
              label="Stream responses"
              set={(val) => {
                setStreamResponses(val);
                void updatePref({ streamResponses: val });
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-6 py-4 border-b border-line">
            <div>
              <div className="font-semibold text-sm">Save conversation history</div>
              <div className="text-[13px] text-mute mt-0.5">
                Keep chats and creations synced to your workspace.
              </div>
            </div>
            <Toggle
              on={saveHistory}
              label="Save conversation history"
              set={(val) => {
                setSaveHistory(val);
                void updatePref({ saveHistory: val });
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-6 py-4 border-b border-line">
            <div>
              <div className="font-semibold text-sm">Desktop notifications</div>
              <div className="text-[13px] text-mute mt-0.5">
                Alert when background video generation completes.
              </div>
            </div>
            <Toggle
              on={desktopNotifications}
              label="Desktop notifications"
              set={(val) => {
                setDesktopNotifications(val);
                void updatePref({ desktopNotifications: val });
              }}
            />
          </div>

          <div className="py-4 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="font-semibold text-sm">Install Firdavs AI app</div>
              <div className="text-[13px] text-mute mt-0.5">
                Launch Firdavs AI in standalone mode on desktop or mobile.
              </div>
            </div>
            <PWAInstallButton variant="card" />
          </div>
        </Card>
      )}

      {tab === 'application' && (
        <Card className="p-6 flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-line">
            <div className="flex items-center gap-3.5 min-w-0">
              <img
                src="/icon.svg"
                alt="Firdavs AI icon"
                className="w-12 h-12 rounded-2xl shadow-soft shrink-0"
              />
              <div className="min-w-0">
                <div className="font-display font-bold text-base">Firdavs AI</div>
                <div className="text-[13px] text-mute">
                  Your Personal AI Workspace · Installable PWA
                </div>
              </div>
            </div>
            <PWAInstallButton variant="card" />
          </div>

          <div className="grid sm:grid-cols-2 gap-3 text-sm">
            <div className="p-4 rounded-xl bg-bg border border-line">
              <div className="text-xs font-semibold text-mute">App Mode</div>
              <div className="font-bold mt-1 text-ink">
                {isInstalled ? 'Standalone installed app' : 'Browser workspace'}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-bg border border-line">
              <div className="text-xs font-semibold text-mute">Network Status</div>
              <div className="font-bold mt-1 text-ink">
                {isOnline ? 'Online · Cloud AI connected' : 'Offline · Cached shell active'}
              </div>
            </div>
          </div>

          <div className="text-xs text-mute leading-relaxed">
            Installing Firdavs AI adds a desktop or home screen shortcut and opens your workspace in a dedicated window with cached shell assets for faster startup.
          </div>
        </Card>
      )}

      {tab === 'security' && (
        <Card className="p-6 flex flex-col gap-5">
          <div className="flex items-center justify-between gap-4 pb-4 border-b border-line">
            <div>
              <div className="font-semibold text-sm">Email verification</div>
              <div className="text-[13px] text-mute mt-0.5">{email || 'Verified account'}</div>
            </div>
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
              <Icon n="checkCircle" s={15} />
              Verified
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {user.providerData.some((p) => p.providerId === 'password') && email && (
              <Button
                variant="secondary"
                onClick={async () => {
                  await sendResetPassword(email);
                  pushToast('Password reset sent', `Check ${email}`, 'success');
                }}
              >
                Send password reset
              </Button>
            )}

            <Button variant="danger" onClick={() => void logOut()}>
              <Icon n="logout" s={15} />
              Sign out
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
};
