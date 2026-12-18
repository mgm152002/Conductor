import { useLayoutEffect, useRef } from 'react';

const controls = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable="true"]';

/** Only the frontmost dialog owns Tab and Escape. Menus may be portalled to body. */
export function useModalFocus(open: boolean, onClose: () => void, focusField = false) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const popup = panel.current;
    if (!open || !popup) return;
    const previous = document.activeElement;
    const field = focusField && popup.querySelector<HTMLElement>(
      'input:enabled:not([type="file"]):not([type="hidden"]), textarea:enabled, select:enabled',
    );
    if (!popup.contains(previous)) (field || popup).focus({ preventScroll: true });

    function onKey(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || !popup ||
          (event.key !== 'Escape' && event.key !== 'Tab')) return;
      const dialogs = document.querySelectorAll('[aria-modal="true"]');
      if (dialogs[dialogs.length - 1] !== popup) return;
      if (event.target instanceof Element && event.target.closest('[role="menu"], [role="listbox"]')) return;
      if (typeof popup.showPopover === 'function' && popup.querySelector('[popover]:popover-open')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
        return;
      }
      const items = Array.from(popup.querySelectorAll<HTMLElement>(controls)).filter(
        (el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length,
      );
      const active = document.activeElement;
      if (active === popup || !popup.contains(active) || active === (event.shiftKey ? items[0] : items.at(-1))) {
        event.preventDefault();
        ((event.shiftKey ? items.at(-1) : items[0]) ?? popup).focus();
      }
    }

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open, focusField]);

  return panel;
}
