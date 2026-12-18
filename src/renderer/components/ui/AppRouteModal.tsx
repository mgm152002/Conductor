import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocus } from '../../hooks/useModalFocus';
import { XIcon } from './icons';
import { Button } from './primitives';

// Close buttons, Escape and backdrop clicks commit fields and animate together.
const CloseContext = createContext<(() => void) | null>(null);

export function AppRouteModal({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }): React.JSX.Element {
  const timer = useRef<number | undefined>(undefined);
  const backdropPress = useRef(false);
  const [closing, setClosing] = useState(false);
  const [shown, setShown] = useState(false);

  const close = (): void => {
    if (timer.current !== undefined) return;
    // Commit-on-blur fields would drop what was typed when the modal unmounts.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && popup.current?.contains(focused)) focused.blur();
    setClosing(true);
    const reduced = document.documentElement.hasAttribute('data-reduce-motion') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    timer.current = window.setTimeout(onClose, reduced ? 0 : 150);
  };

  const popup = useModalFocus(true, close);
  useEffect(() => {
    const frame = requestAnimationFrame(() => { setShown(true); });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer.current);
    };
  }, []);

  const visible = shown && !closing;
  return createPortal(
    <>
      <div aria-hidden className={`dialog-backdrop fixed inset-0 z-50 transition-opacity duration-150 ease-out ${visible ? 'opacity-100' : 'opacity-0'}`} />
      <div
        className="app-no-drag fixed inset-0 z-50 flex items-center justify-center sm:p-6 sm:pt-[max(1.5rem,28px)] lg:p-10"
        onPointerDown={(event) => { backdropPress.current = event.target === event.currentTarget; }}
        onClick={(event) => { if (backdropPress.current && event.target === event.currentTarget) close(); backdropPress.current = false; }}
      >
        <div
          ref={popup}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          tabIndex={-1}
          data-slot="dialog-popup"
          data-app-modal=""
          className={`relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground outline-none transition-[opacity,scale] duration-150 ease-out sm:max-h-[60rem] sm:max-w-[80rem] sm:rounded-2xl sm:border sm:border-border sm:shadow-2xl/40 ${visible ? 'scale-100 opacity-100' : 'scale-[0.985] opacity-0'}`}
        >
          <CloseContext.Provider value={close}>{children}</CloseContext.Provider>
        </div>
      </div>
    </>,
    document.body,
  );
}

/** The ✕ at the right of a modal page's header. */
export function AppRouteModalClose({ onClose }: { onClose: () => void }): React.JSX.Element {
  const close = useContext(CloseContext) ?? onClose;
  return (
    <Button size="icon" variant="ghost" aria-label="Close" title="Close (Esc)" onClick={close}>
      <XIcon size={16} />
    </Button>
  );
}
