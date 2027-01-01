import { useEffect, useRef, useState } from 'react';
import { Recorder } from './Recorder';
import { ImageMarkup } from '../attachments/ImageMarkup';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Code,
  Globe,
  MousePointer2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import type { PreviewAction } from '@shared/desk';
import { cn } from '../../lib/cn';
import { DeskAlert, DeskEmptyState, errorText, insertContext, Tool } from './controls';
import { MenuSelect } from '../ui/MenuSelect';

const tab = () => ({ id: crypto.randomUUID(), title: 'New tab', url: '' });

export default function Browser({
  taskId,
  active,
  request,
}: {
  taskId: string;
  active: boolean;
  request: { url: string } | null;
}) {
  const [tabs, setTabs] = useState(() => [tab()]);
  const [id, select] = useState(tabs[0]!.id);
  const [address, setAddress] = useState('');
  const [error, fail] = useState('');
  const [picking, pick] = useState(false);
  const [markup, annotate] = useState<{ data: string; url: string }>();
  const [find, toggle] = useState(false);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [scheme, setScheme] = useState<'system' | 'dark' | 'light'>('system');
  const host = useRef<HTMLDivElement>(null);
  const open = tabs.find((t) => t.id === id)!;
  const live = !!open.url;
  const ids = useRef(new Set<string>());
  const epoch = useRef(0);

  useEffect(() => {
    pick(false);
    const stamp = ++epoch.current;
    return () => {
      epoch.current = stamp + 1;
    };
  }, [taskId, id, active]);

  const previous = useRef<typeof request>(null);

  async function run(action: PreviewAction, target: string = id) {
    const stamp = epoch.current;
    const info = await window.conductor.desk.preview(taskId, target, action);
    if (info.image && stamp !== epoch.current) return;
    if (info.url) setTabs((all) => all.map((t) => (t.id === target ? { ...t, title: info.title || info.url, url: info.url } : t)));
    if (info.image) {
      const blob = Uint8Array.from(atob(info.image.split(',')[1]!), (c) => c.charCodeAt(0));
      insertContext(
        {
          kind: 'browser',
          label: (info.title || info.url) + (info.selector ? ' · ' + info.selector : ''),
          payload: 'Page: ' + info.url + (info.selector ? '\nElement: ' + info.selector : ''),
          source: { url: info.url },
        },
        new File([blob], 'preview.png', { type: 'image/png' }),
      );
    }
  }

  function send(action: PreviewAction, target: string = id) {
    fail('');
    void run(action, target).catch((e) => fail(errorText(e)));
  }

  function load(url: string) {
    const value = url.trim();
    if (!value) return;
    ids.current.add(id);
    send({
      op: 'load',
      url: /^https?:\/\//i.test(value) ? value : (/^(localhost|127\.|0\.0\.0\.0)/.test(value) ? 'http://' : 'https://') + value,
    });
  }

  function closeTab(targetId: string) {
    send({ op: 'close' }, targetId);
    ids.current.delete(targetId);
    const next = tabs.length === 1 ? [tab()] : tabs.filter((t) => t.id !== targetId);
    setTabs(next);
    if (targetId === id) select(next[0]!.id);
  }

  useEffect(() => {
    if (!request || request === previous.current) return;
    const timer = setTimeout(() => {
      previous.current = request;
      load(request.url);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  useEffect(() => setAddress(open.url), [open.url, id]);
  useEffect(() => setScheme('system'), [id]);

  useEffect(() => {
    const current = ids.current;
    return () => {
      for (const key of current) void window.conductor.desk.preview(taskId, key, { op: 'close' }).catch(() => {});
    };
  }, [taskId]);

  useEffect(() => {
    if (!live || !active) return;
    const el = host.current!;
    const invoke = (action: PreviewAction) => window.conductor.desk.preview(taskId, id, action);
    let last = '';
    function update() {
      const rect = el.getBoundingClientRect();
      const hidden =
        document.hidden ||
        !rect.width ||
        !rect.height ||
        document.querySelector('[aria-modal="true"],dialog[open],[role="menu"],[role="listbox"]');
      const factor = Math.min(zoom / 100, width ? rect.width / width : 3, height ? rect.height / height : 3);
      const w = width ? width * factor : rect.width;
      const h = height ? height * factor : rect.height;
      const action: PreviewAction = hidden
        ? { op: 'hide' }
        : {
            op: 'show',
            x: Math.max(0, Math.round(rect.x + (rect.width - w) / 2)),
            y: Math.max(0, Math.round(rect.y)),
            width: Math.max(1, Math.floor(w)),
            height: Math.max(1, Math.floor(h)),
            zoom: Math.max(0.25, factor),
          };
      const key = JSON.stringify(action);
      if (key !== last) {
        last = key;
        void invoke(action).catch((e) => fail(errorText(e)));
      }
    }
    update();
    const resize = new ResizeObserver(update);
    resize.observe(el);
    // Watch for modals/dialogs/menus opening or closing instead of polling every 120ms.
    let rafId = 0;
    const scheduleUpdate = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        update();
      });
    };
    const bodyObserver = new MutationObserver(scheduleUpdate);
    bodyObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'aria-modal', 'role'] });
    document.addEventListener('visibilitychange', scheduleUpdate);
    window.addEventListener('resize', scheduleUpdate);
    const info = setInterval(() => {
      if (document.hidden) return;
      void invoke({ op: 'info' })
        .then((r) => {
          if (!r.url) return;
          const nextTitle = r.title || r.url;
          setTabs((all) => {
            const cur = all.find((t) => t.id === id);
            if (cur && cur.url === r.url && cur.title === nextTitle) return all;
            return all.map((t) => (t.id === id ? { ...t, url: r.url, title: nextTitle } : t));
          });
        })
        .catch(() => {});
    }, 1500);
    return () => {
      resize.disconnect();
      bodyObserver.disconnect();
      document.removeEventListener('visibilitychange', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      clearInterval(info);
      void invoke({ op: 'hide' }).catch(() => {});
    };
  }, [id, live, active, taskId, width, height, zoom]);

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      {/* Browser tab strip */}
      <div className="desk-bar">
        {tabs.map((t) => {
          const isActive = t.id === id;
          return (
            <div
              key={t.id}
              className={cn(
                'inline-flex h-7 max-w-40 shrink-0 items-center rounded-md border transition-colors',
                isActive ? 'border-border bg-accent text-foreground' : 'border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              <button
                type="button"
                aria-pressed={isActive}
                className="!h-full min-w-0 !rounded-r-none !bg-transparent !px-2"
                onClick={() => select(t.id)}
                title={t.title}
              >
                <Globe size={11.5} className="shrink-0 opacity-70" />
                <span className="truncate">{t.title}</span>
              </button>
              <button
                type="button"
                aria-label="Close tab"
                onClick={() => closeTab(t.id)}
                className="!h-full !rounded-l-none !bg-transparent !px-1 text-muted-foreground hover:text-foreground"
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
        <Tool
          icon={Plus}
          label="New tab"
          click={() => {
            const t = tab();
            setTabs([...tabs, t]);
            select(t.id);
          }}
        />
      </div>

      {/* Navigation & address bar */}
      <form
        className="desk-bar"
        onSubmit={(e) => {
          e.preventDefault();
          load(address);
        }}
      >
        <Tool icon={ArrowLeft} label="Back" disabled={!live} click={() => send({ op: 'back' })} />
        <Tool icon={ArrowRight} label="Forward" disabled={!live} click={() => send({ op: 'forward' })} />
        <Tool icon={RefreshCw} label="Reload page" disabled={!live} click={() => send({ op: 'reload' })} />
        <input
          className="flex-1 font-mono text-[11.5px]"
          aria-label="Address"
          placeholder="localhost:3000 or https://…"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <button type="submit" className="desk-btn-primary" disabled={!address.trim()}>
          Go
        </button>
        <Tool
          icon={Search}
          label="Find on page"
          active={find}
          disabled={!live}
          click={() => {
            if (find) send({ op: 'find', text: '' });
            toggle(!find);
          }}
        />
      </form>

      {find && (
        <div className="desk-bar">
          <input
            autoFocus
            className="flex-1"
            placeholder="Find on page and press Enter…"
            onKeyDown={(e) => {
              if (e.key === 'Enter') send({ op: 'find', text: e.currentTarget.value });
              if (e.key === 'Escape') {
                send({ op: 'find', text: '' });
                toggle(false);
              }
            }}
          />
          <Tool
            icon={X}
            label="Close find"
            click={() => {
              send({ op: 'find', text: '' });
              toggle(false);
            }}
          />
        </div>
      )}

      {/* Viewport & inspection controls */}
      <div className="desk-bar">
        <MenuSelect
          label="Viewport"
          value={String(width === 0 ? 0 : Math.min(width, height))}
          onChange={(next) => {
            const w = Number(next);
            setWidth(w);
            setHeight(w === 390 ? 844 : w === 768 ? 1024 : 0);
          }}
          options={[
            { value: '0', label: 'Fit' },
            { value: '390', label: 'Phone' },
            { value: '768', label: 'Tablet' },
          ]}
        />
        <Tool
          icon={RotateCw}
          label="Rotate viewport"
          disabled={!width}
          click={() => {
            setHeight(width);
            setWidth(height);
          }}
        />
        <MenuSelect
          label="Zoom"
          value={String(zoom)}
          onChange={(next) => setZoom(Number(next))}
          options={[50, 75, 90, 100, 125, 150].map((n) => ({ value: String(n), label: `${n}%` }))}
        />
        <MenuSelect
          label="Page appearance"
          key={id}
          disabled={!live}
          value={scheme}
          onChange={(next) => {
            const v = next as 'system' | 'dark' | 'light';
            setScheme(v);
            send({ op: 'scheme', value: v });
          }}
          options={[
            { value: 'system', label: 'System' },
            { value: 'dark', label: 'Dark' },
            { value: 'light', label: 'Light' },
          ]}
        />
        <span className="flex-1" />
        <Tool icon={Code} label="Inspect page" click={() => send({ op: 'inspect' })} disabled={!live} />
        <Tool
          icon={MousePointer2}
          label="Pick page element"
          active={picking}
          disabled={!live || picking}
          click={() => {
            pick(true);
            void run({ op: 'pick' })
              .catch((e) => fail(errorText(e)))
              .finally(() => pick(false));
          }}
        />
        <Tool
          icon={Pencil}
          label="Annotate page"
          disabled={!live}
          click={() =>
            void window.conductor.desk
              .preview(taskId, id, { op: 'capture' })
              .then((r) => {
                if (r.image) annotate({ data: r.image, url: r.url });
              })
              .catch((e) => fail(errorText(e)))
          }
        />
        <Tool icon={Camera} label="Attach page screenshot" click={() => send({ op: 'capture' })} disabled={!live}>
          Capture
        </Tool>
      </div>

      {picking && (
        <DeskAlert
          tone="info"
          message="Click any element on the page to attach its selector and screenshot to your draft. Press Escape to cancel."
        />
      )}
      {markup && (
        <ImageMarkup
          name="page.png"
          data={markup.data}
          attach={(file) => insertContext('Page: ' + markup.url, file)}
          close={() => annotate(undefined)}
        />
      )}
      {live && <Recorder taskId={taskId} id={id} active={active} />}
      {error && <DeskAlert message={error} onDismiss={() => fail('')} />}

      <div ref={host} className="min-h-0 flex-1 bg-muted/20">
        {!live && (
          <DeskEmptyState
            icon={Globe}
            title="Preview browser"
            description="Enter a local dev server URL like localhost:3000 or any webpage to inspect, pick elements, annotate screenshots, or record flows."
          />
        )}
      </div>
    </div>
  );
}
