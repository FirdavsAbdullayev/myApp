import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useAppStore } from '../stores/useAppStore.ts';
import { Icon } from './Icons.tsx';

export const Button: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    size?: 'sm' | 'md';
  }
> = ({ variant = 'primary', size = 'md', className = '', children, ...props }) => {
  const base =
    'inline-flex items-center justify-center gap-2 font-semibold transition whitespace-nowrap disabled:opacity-45 disabled:pointer-events-none cursor-pointer';
  const sizing = size === 'sm' ? 'text-xs px-3 py-1.5 rounded-lg' : 'text-sm px-4 py-2.5 rounded-xl';
  const styles =
    variant === 'primary'
      ? 'grad glow text-white hover:brightness-110 active:scale-[0.99]'
      : variant === 'secondary'
        ? 'bg-surface border border-line text-ink hover:bg-soft hover:border-brand/40'
        : variant === 'danger'
          ? 'bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-100/70'
          : 'text-mute hover:text-ink hover:bg-soft';

  return (
    <button type="button" className={`${base} ${sizing} ${styles} ${className}`} {...props}>
      {children}
    </button>
  );
};

export const Card: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className = '' }) => (
  <div className={`bg-surface border border-line rounded-2xl shadow-soft ${className}`}>{children}</div>
);

export const SegmentedTabs: React.FC<{
  items: Array<{ id: string; label: string; icon?: string }>;
  value: string;
  onChange: (id: string) => void;
  className?: string;
}> = ({ items, value, onChange, className = '' }) => (
  <div
    role="tablist"
    className={`inline-flex max-w-full overflow-x-auto items-center gap-1 p-1 rounded-xl bg-soft border border-line/70 ${className}`}
  >
    {items.map((item) => {
      const active = item.id === value;
      return (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={active}
          onClick={() => onChange(item.id)}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[13px] font-semibold transition whitespace-nowrap cursor-pointer ${
            active
              ? 'bg-surface text-brand shadow-soft'
              : 'text-mute hover:text-ink'
          }`}
        >
          {item.icon && <Icon n={item.icon} s={14} />}
          {item.label}
        </button>
      );
    })}
  </div>
);

export const EmptyState: React.FC<{
  icon: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ icon, title, description, action }) => (
  <div className="text-center py-14 px-6 border border-dashed border-line rounded-2xl bg-surface/60">
    <div className="mx-auto w-11 h-11 rounded-xl grid place-items-center grad glow text-white mb-4">
      <Icon n={icon} s={20} />
    </div>
    <div className="font-display font-bold text-[15px]">{title}</div>
    <p className="text-sm text-mute mt-1 max-w-sm mx-auto leading-relaxed">{description}</p>
    {action && <div className="mt-5 flex justify-center">{action}</div>}
  </div>
);

export const ErrorBanner: React.FC<{
  message: string;
  onDismiss?: () => void;
}> = ({ message, onDismiss }) => {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/80 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon n="alert" s={16} className="shrink-0 mt-0.5" />
        <span className="leading-snug break-words">{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss error"
          className="text-red-500 hover:text-red-700 shrink-0"
        >
          <Icon n="close" s={14} />
        </button>
      )}
    </div>
  );
};

export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title?: string;
  maxWidth?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, maxWidth = 'max-w-xl', children }) => (
  <AnimatePresence>
    {open && (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        onClick={onClose}
        className="fixed inset-0 z-50 bg-ink/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-3 sm:p-4 md:p-6 overflow-y-auto"
      >
        <motion.div
          initial={{ opacity: 0, y: 10, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.98 }}
          transition={{ duration: 0.18 }}
          onClick={(e) => e.stopPropagation()}
          className={`w-full ${maxWidth} max-h-[90vh] overflow-y-auto bg-surface border border-line rounded-2xl shadow-soft`}
        >
          {title && (
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <h3 className="font-display font-bold text-[15px]">{title}</h3>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close modal"
                className="p-1 text-mute hover:text-ink rounded-lg hover:bg-soft"
              >
                <Icon n="close" s={16} />
              </button>
            </div>
          )}
          {children}
        </motion.div>
      </motion.div>
    )}
  </AnimatePresence>
);

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useAppStore();

  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 md:bottom-5 right-4 z-50 flex flex-col gap-2 w-[min(360px,calc(100vw-2rem))] pointer-events-none"
    >
      <AnimatePresence>
        {toasts.map((toast) => (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={{ duration: 0.18 }}
            className="pointer-events-auto bg-surface border border-line rounded-xl shadow-soft p-3.5 flex items-start gap-3"
          >
            <div
              className={`mt-0.5 shrink-0 ${
                toast.tone === 'error'
                  ? 'text-red-500'
                  : toast.tone === 'success'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-brand'
              }`}
            >
              <Icon
                n={toast.tone === 'error' ? 'alert' : toast.tone === 'success' ? 'checkCircle' : 'sparkle'}
                s={16}
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-bold text-ink leading-tight">{toast.title}</div>
              {toast.detail && (
                <div className="text-[12px] text-mute mt-0.5 line-clamp-2">{toast.detail}</div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              aria-label="Dismiss notification"
              className="text-mute hover:text-ink shrink-0"
            >
              <Icon n="close" s={14} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
};
