import { createContext, useContext, useState, type CSSProperties, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import { createComponentImplementation, type ReactComponentImplementation } from '@a2ui/react';
import { Catalog } from '@a2ui/web_core';
import { ComponentCommonSchema } from '@a2ui/web_core/v1_0';
import {
  AudioPlayerApi, BASIC_FUNCTIONS, ButtonApi, CardApi, CheckBoxApi, ChoicePickerApi, ColumnApi, DateTimeInputApi, DividerApi,
  IconApi, ImageApi, ListApi, ModalApi, RowApi, SliderApi, TabsApi, TextApi, TextFieldApi, VideoApi,
} from '@a2ui/web_core/catalogs/basic/v1';
import {
  ArrowLeft, ArrowRight, Bell, BellOff, Calendar, CalendarDays, Camera, Check, CircleAlert, CircleQuestionMark, CircleUser,
  CreditCard, Download, Ellipsis, EllipsisVertical, Eye, EyeOff, FastForward, Folder, Heart, HeartOff, House, Image as ImageGlyph,
  Info, Lock, LockOpen, Mail, MapPin, Menu, Paperclip, Pause, Pencil, Phone, Play, Plus, Printer, RefreshCw, Rewind, Search, Send,
  Settings, Share2, ShoppingCart, SkipBack, SkipForward, Square, Star, StarHalf, StarOff, Trash2, TriangleAlert, Upload, User,
  Volume1, Volume2, VolumeOff, VolumeX, X, type LucideIcon,
} from 'lucide-react';
import { A2UI_BASIC_CATALOG_ID } from '@shared/a2ui';
import { cn } from '../../../lib/cn';
import { Button, Dialog, inputClassName, textareaClassName } from '../../ui/primitives';

// Conductor's implementation of the A2UI v1.0 basic catalog. The component
// APIs (names, schemas, validation) are the official ones from
// @a2ui/web_core, so agents write standard A2UI; only the rendering is ours,
// built from the app's own primitives and tokens so a generated form looks
// like the rest of Conductor in light and dark.

type Child = string | { id: string; basePath: string };
type Build = (id: string, basePath?: string) => ReactNode;

function children(list: readonly Child[] | undefined, build: Build): ReactNode[] {
  return (list ?? []).map((child) => (typeof child === 'string' ? build(child) : build(child.id, child.basePath)));
}

/** A2UI `weight` is flex-grow inside a Row or Column. */
const weighted = (weight: number | undefined): CSSProperties | undefined => (weight === undefined ? undefined : { flexGrow: weight, minWidth: 0 });

const JUSTIFY: Record<string, string> = {
  start: 'justify-start', center: 'justify-center', end: 'justify-end', spaceBetween: 'justify-between',
  spaceAround: 'justify-around', spaceEvenly: 'justify-evenly', stretch: 'justify-stretch',
};
const ALIGN: Record<string, string> = { start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch' };

/** A field's errors appear once the user has left it, not on a fresh form. */
const TouchedContext = createContext(false);

/** Wraps a field and marks it touched when focus leaves it. */
function Field({ as: Tag, style, className, children }: { as: 'label' | 'fieldset'; style?: CSSProperties | undefined; className: string; children: ReactNode }): React.JSX.Element {
  const [touched, setTouched] = useState(false);
  return (
    <Tag style={style} className={className} onBlur={() => { setTouched(true); }}>
      <TouchedContext.Provider value={touched}>{children}</TouchedContext.Provider>
    </Tag>
  );
}

function Errors({ errors, refCb }: { errors: string[] | undefined; refCb?: ((el: Element | null) => void) | undefined }): React.JSX.Element | null {
  const touched = useContext(TouchedContext);
  if (!touched || errors === undefined || errors.length === 0) return null;
  return <p ref={refCb} className="text-3xs text-destructive-foreground">{errors.join(' ')}</p>;
}

const fieldLabel = 'text-xs font-medium text-foreground';

/** Markdown takes only a string; a binding can resolve to anything. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try { return JSON.stringify(value); } catch { return ''; }
}

const Text = createComponentImplementation(TextApi, ({ props }) => (
  <div
    style={weighted(props.weight)}
    className={cn('min-w-0 break-words [&_p]:m-0 [&_code]:rounded [&_code]:bg-code [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.85em] [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5',
      props.variant === 'caption' ? 'text-2xs text-muted-foreground' : 'text-sm leading-relaxed text-foreground')}
  >
    {/* Simple Markdown only, per the spec: no HTML, links or images. */}
    <ReactMarkdown skipHtml allowedElements={['p', 'strong', 'em', 'del', 'code', 'ul', 'ol', 'li']} unwrapDisallowed>
      {textOf(props.text)}
    </ReactMarkdown>
  </div>
));

const IMAGE_SIZE: Record<string, string> = {
  icon: 'size-6 rounded-md', avatar: 'size-10 rounded-full', smallFeature: 'h-24 w-full rounded-lg',
  mediumFeature: 'h-40 w-full rounded-lg', largeFeature: 'h-64 w-full rounded-xl', header: 'h-32 w-full rounded-xl',
};
const FIT: Record<string, CSSProperties['objectFit']> = { contain: 'contain', cover: 'cover', fill: 'fill', none: 'none', scaleDown: 'scale-down' };

const ImageView = createComponentImplementation(ImageApi, ({ props }) => {
  const size = IMAGE_SIZE[props.variant ?? 'mediumFeature'];
  // The app loads no remote images; only inline data images are shown.
  if (!/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/i.test(props.url ?? '')) {
    return (
      <div style={weighted(props.weight)} className={cn('flex items-center justify-center border border-dashed border-border bg-muted text-muted-foreground', size)} role="img" aria-label={props.description ?? 'Image'}>
        <ImageGlyph size={16} aria-hidden="true" />
      </div>
    );
  }
  return <img src={props.url} alt={props.description ?? ''} style={{ ...weighted(props.weight), objectFit: FIT[props.fit ?? 'fill'] }} className={cn('border border-border', size)} />;
});

const ICONS: Record<string, LucideIcon> = {
  accountCircle: CircleUser, add: Plus, arrowBack: ArrowLeft, arrowForward: ArrowRight, attachFile: Paperclip, calendarToday: Calendar,
  call: Phone, camera: Camera, check: Check, close: X, delete: Trash2, download: Download, edit: Pencil, event: CalendarDays,
  error: CircleAlert, fastForward: FastForward, favorite: Heart, favoriteOff: HeartOff, folder: Folder, help: CircleQuestionMark,
  home: House, info: Info, locationOn: MapPin, lock: Lock, lockOpen: LockOpen, mail: Mail, menu: Menu, moreVert: EllipsisVertical,
  moreHoriz: Ellipsis, notificationsOff: BellOff, notifications: Bell, pause: Pause, payment: CreditCard, person: User, phone: Phone,
  photo: ImageGlyph, play: Play, print: Printer, refresh: RefreshCw, rewind: Rewind, search: Search, send: Send, settings: Settings,
  share: Share2, shoppingCart: ShoppingCart, skipNext: SkipForward, skipPrevious: SkipBack, star: Star, starHalf: StarHalf,
  starOff: StarOff, stop: Square, upload: Upload, visibility: Eye, visibilityOff: EyeOff, volumeDown: Volume1, volumeMute: VolumeX,
  volumeOff: VolumeOff, volumeUp: Volume2, warning: TriangleAlert,
};

const Icon = createComponentImplementation(IconApi, ({ props }) => {
  const name = props.name as unknown;
  if (name !== null && typeof name === 'object' && typeof (name as { svgPath?: unknown }).svgPath === 'string') {
    return (
      <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-muted-foreground" style={weighted(props.weight)} aria-hidden="true">
        <path d={(name as { svgPath: string }).svgPath} fill="currentColor" />
      </svg>
    );
  }
  const Glyph = typeof name === 'string' ? ICONS[name] : undefined;
  return Glyph === undefined ? null : <Glyph size={16} className="shrink-0 text-muted-foreground" style={weighted(props.weight)} aria-hidden="true" />;
});

/** Media isn't played inside a reply; say what it is instead. */
function mediaNote(kind: string, description: string | undefined, weight: number | undefined): React.JSX.Element {
  return (
    <p style={weighted(weight)} className="rounded-lg border border-border bg-muted px-2.5 py-1.5 text-2xs text-muted-foreground">
      {kind}{description !== undefined && description !== '' ? `: ${description}` : ''} (not played in chat)
    </p>
  );
}
const Video = createComponentImplementation(VideoApi, ({ props }) => mediaNote('Video', undefined, props.weight));
const AudioPlayer = createComponentImplementation(AudioPlayerApi, ({ props }) => mediaNote('Audio', props.description, props.weight));

const Row = createComponentImplementation(RowApi, ({ props, buildChild }) => (
  <div style={weighted(props.weight)} className={cn('flex min-w-0 flex-row flex-wrap gap-2', JUSTIFY[props.justify ?? 'start'], ALIGN[props.align ?? 'stretch'])}>
    {children(props.children as Child[] | undefined, buildChild)}
  </div>
));

const Column = createComponentImplementation(ColumnApi, ({ props, buildChild }) => (
  <div style={weighted(props.weight)} className={cn('flex min-w-0 flex-col gap-2.5', JUSTIFY[props.justify ?? 'start'], ALIGN[props.align ?? 'stretch'])}>
    {children(props.children as Child[] | undefined, buildChild)}
  </div>
));

const List = createComponentImplementation(ListApi, ({ props, buildChild }) => (
  <div
    role="list"
    style={weighted(props.weight)}
    className={cn('flex min-w-0 gap-2', props.direction === 'horizontal' ? 'flex-row overflow-x-auto pb-1' : 'flex-col', ALIGN[props.align ?? 'stretch'])}
  >
    {children(props.children as Child[] | undefined, buildChild).map((node, i) => <div key={i} role="listitem" className="min-w-0">{node}</div>)}
  </div>
));

const Card = createComponentImplementation(CardApi, ({ props, buildChild }) => (
  <div style={weighted(props.weight)} className="min-w-0 rounded-xl border border-border bg-card px-3 py-2.5">
    {props.child !== undefined ? buildChild(props.child as string) : null}
  </div>
));

const Tabs = createComponentImplementation(TabsApi, ({ props, buildChild }) => {
  const [active, setActive] = useState(0);
  const tabs = props.tabs ?? [];
  const current = tabs[Math.min(active, tabs.length - 1)];
  return (
    <div style={weighted(props.weight)} className="flex min-w-0 flex-col gap-2.5">
      <div role="tablist" className="flex w-fit max-w-full items-center gap-0.5 overflow-x-auto rounded-full border border-border p-0.5">
        {tabs.map((tab, i) => (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={i === active}
            onClick={() => { setActive(i); }}
            className={cn('cursor-pointer whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              i === active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            {tab.title}
          </button>
        ))}
      </div>
      <div role="tabpanel">{current !== undefined ? buildChild(current.child as string) : null}</div>
    </div>
  );
});

const Modal = createComponentImplementation(ModalApi, ({ props, buildChild }) => {
  const [open, setOpen] = useState(false);
  return (
    <div style={weighted(props.weight)} className="min-w-0">
      {/* The trigger opens the dialog instead of firing its own action. */}
      <div onClickCapture={(event) => { event.preventDefault(); event.stopPropagation(); setOpen(true); }}>
        {buildChild(props.trigger as string)}
      </div>
      <Dialog open={open} onClose={() => { setOpen(false); }} title="Details">
        {open ? buildChild(props.content as string) : null}
      </Dialog>
    </div>
  );
});

const Divider = createComponentImplementation(DividerApi, ({ props }) => (props.axis === 'vertical'
  ? <div role="separator" aria-orientation="vertical" style={weighted(props.weight)} className="w-px self-stretch bg-border" />
  : <hr style={weighted(props.weight)} className="my-0.5 border-t border-border" />));

const BUTTON_VARIANT = { primary: 'primary', default: 'outline', borderless: 'ghost' } as const;

const ButtonView = createComponentImplementation(ButtonApi, ({ props, buildChild, accessibilityRef }) => (
  <Button
    ref={accessibilityRef}
    size="sm"
    variant={BUTTON_VARIANT[props.variant ?? 'default']}
    disabled={props.isValid === false}
    title={props.validationErrors?.join(' ')}
    style={weighted(props.weight)}
    className="[&_a2ui-react-text_div]:text-inherit"
    onClick={() => { void props.action?.(); }}
  >
    {props.child !== undefined ? buildChild(props.child as string) : null}
  </Button>
));

const TextField = createComponentImplementation(TextFieldApi, ({ props, accessibilityRef, validationErrorsRef }) => {
  const variant = props.variant ?? 'shortText';
  const common = {
    value: props.value ?? '',
    placeholder: props.placeholder ?? undefined,
    'aria-invalid': props.isValid === false ? true : undefined,
  };
  return (
    <Field as="label" style={weighted(props.weight)} className="flex min-w-0 flex-col gap-1">
      {props.label ? <span className={fieldLabel}>{props.label}</span> : null}
      {variant === 'longText' ? (
        <textarea ref={accessibilityRef} rows={3} className={textareaClassName} {...common} onChange={(e) => { props.setValue(e.target.value); }} />
      ) : (
        <input
          ref={accessibilityRef}
          type={variant === 'number' ? 'number' : variant === 'obscured' ? 'password' : 'text'}
          className={inputClassName}
          {...common}
          onChange={(e) => { props.setValue(e.target.value); }}
        />
      )}
      <Errors errors={props.validationErrors} refCb={validationErrorsRef} />
    </Field>
  );
});

const CheckBox = createComponentImplementation(CheckBoxApi, ({ props, accessibilityRef, validationErrorsRef }) => (
  <Field as="label" style={weighted(props.weight)} className="flex min-w-0 cursor-pointer items-center gap-2 text-sm text-foreground">
    <input ref={accessibilityRef} type="checkbox" checked={props.value === true} onChange={(e) => { props.setValue(e.target.checked); }} className="size-4 cursor-pointer accent-[var(--primary)]" />
    <span className="min-w-0">{props.label}</span>
    <Errors errors={props.validationErrors} refCb={validationErrorsRef} />
  </Field>
));

const ChoicePicker = createComponentImplementation(ChoicePickerApi, ({ props, validationErrorsRef }) => {
  const [filter, setFilter] = useState('');
  const multi = props.variant === 'multipleSelection';
  const selected = Array.isArray(props.value) ? props.value : [];
  const options = (props.options ?? []).filter((o) => filter === '' || String(o.label).toLowerCase().includes(filter.toLowerCase()));
  const toggle = (value: string): void => {
    props.setValue(multi ? (selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]) : [value]);
  };
  const chips = props.displayStyle === 'chips';
  return (
    <Field as="fieldset" style={weighted(props.weight)} className="flex min-w-0 flex-col gap-1.5">
      {props.label ? <legend className={cn(fieldLabel, 'mb-1.5')}>{props.label}</legend> : null}
      {props.filterable ? <input className={inputClassName} placeholder="Filter…" value={filter} onChange={(e) => { setFilter(e.target.value); }} aria-label="Filter options" /> : null}
      <div role={multi ? 'group' : 'radiogroup'} aria-label={props.label ?? undefined} className={chips ? 'flex flex-wrap gap-1.5' : 'flex flex-col gap-1'}>
        {options.map((option) => {
          const on = selected.includes(option.value);
          return (
            <button
              key={option.value}
              type="button"
              role={multi ? 'checkbox' : 'radio'}
              aria-checked={on}
              onClick={() => { toggle(option.value); }}
              className={cn('cursor-pointer border text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                chips ? 'rounded-full px-2.5 py-1' : 'flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left',
                on ? 'border-primary/50 bg-primary/10 text-foreground' : 'border-border text-foreground/80 hover:bg-accent')}
            >
              {chips ? null : (
                <span aria-hidden="true" className={cn('flex size-3.5 shrink-0 items-center justify-center border', multi ? 'rounded-[4px]' : 'rounded-full', on ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
                  {on ? <Check size={10} strokeWidth={3} /> : null}
                </span>
              )}
              <span className="font-medium">{option.label}</span>
            </button>
          );
        })}
      </div>
      <Errors errors={props.validationErrors} refCb={validationErrorsRef} />
    </Field>
  );
});

const Slider = createComponentImplementation(SliderApi, ({ props, accessibilityRef, validationErrorsRef }) => {
  const min = props.min ?? 0;
  const max = props.max;
  const step = props.steps !== undefined && props.steps > 0 ? (max - min) / props.steps : 'any';
  const value = typeof props.value === 'number' ? props.value : min;
  return (
    <Field as="label" style={weighted(props.weight)} className="flex min-w-0 flex-col gap-1">
      <span className="flex items-baseline justify-between gap-2">
        {props.label ? <span className={fieldLabel}>{props.label}</span> : <span />}
        <span className="text-2xs tabular-nums text-muted-foreground">{value}</span>
      </span>
      <input ref={accessibilityRef} type="range" min={min} max={max} step={step} value={value} onChange={(e) => { props.setValue(Number(e.target.value)); }} className="w-full cursor-pointer accent-[var(--primary)]" />
      <Errors errors={props.validationErrors} refCb={validationErrorsRef} />
    </Field>
  );
});

const DateTimeInput = createComponentImplementation(DateTimeInputApi, ({ props, accessibilityRef, validationErrorsRef }) => {
  const date = props.enableDate !== false;
  const time = props.enableTime === true;
  const type = date && time ? 'datetime-local' : time ? 'time' : 'date';
  return (
    <Field as="label" style={weighted(props.weight)} className="flex min-w-0 flex-col gap-1">
      {props.label ? <span className={fieldLabel}>{props.label}</span> : null}
      <input
        ref={accessibilityRef}
        type={type}
        className={inputClassName}
        value={props.value ?? ''}
        min={props.min ?? undefined}
        max={props.max ?? undefined}
        onChange={(e) => { props.setValue(e.target.value); }}
      />
      <Errors errors={props.validationErrors} refCb={validationErrorsRef} />
    </Field>
  );
});

const COMPONENTS: ReactComponentImplementation[] = [
  Text, ImageView, Icon, Video, AudioPlayer, Row, Column, List, Card, Tabs, Modal, Divider,
  ButtonView, TextField, CheckBox, ChoicePicker, Slider, DateTimeInput,
];

// openUrl would let agent UI navigate the app; the chat never opens URLs for it.
const FUNCTIONS = BASIC_FUNCTIONS.filter((fn) => (fn as { name?: string }).name !== 'openUrl');

/** The basic catalog, under its standard id, rendered with Conductor's controls. */
export const conductorCatalog: Catalog<ReactComponentImplementation> = new Catalog(A2UI_BASIC_CATALOG_ID, '1.0', COMPONENTS, FUNCTIONS);

const schemaKeys = (schema: unknown): string[] => Object.keys((schema as { shape?: object }).shape ?? {});
const COMMON_KEYS = ['component', ...schemaKeys(ComponentCommonSchema)];
const ALLOWED = new Map(COMPONENTS.map((c) => [c.name, new Set([...COMMON_KEYS, ...schemaKeys(c.schema)])]));

/** The allowed values of an enum property, looking through optional/default wrappers. */
function enumValues(schema: unknown): readonly string[] | undefined {
  let current = schema as { _def?: { typeName?: string; values?: readonly string[]; innerType?: unknown; schema?: unknown } } | undefined;
  for (let depth = 0; current?._def !== undefined && depth < 6; depth += 1) {
    if (current._def.typeName === 'ZodEnum') return current._def.values;
    current = (current._def.innerType ?? current._def.schema) as typeof current;
  }
  return undefined;
}
const ENUMS = new Map(COMPONENTS.map((c) => [c.name, new Map(
  Object.entries((c.schema as { shape?: Record<string, unknown> }).shape ?? {})
    .map(([key, prop]) => [key, enumValues(prop)] as const)
    .filter((entry): entry is readonly [string, readonly string[]] => entry[1] !== undefined),
)]));

/**
 * The catalog schemas are strict, so one property an agent invented would
 * reject the whole form. Drop properties a known component does not have
 * (reporting them) and leave everything else for the validator to judge.
 */
export function stripUnknownProps(messages: Record<string, unknown>[]): { messages: Record<string, unknown>[]; ignored: string[] } {
  const ignored: string[] = [];
  const out = messages.map((message) => {
    const key = 'createSurface' in message ? 'createSurface' : 'updateComponents' in message ? 'updateComponents' : null;
    if (key === null) return message;
    const body = message[key] as { components?: unknown };
    if (!Array.isArray(body.components)) return message;
    const components = body.components.map((c: unknown) => {
      if (c === null || typeof c !== 'object') return c;
      const component = c as Record<string, unknown>;
      const allowed = typeof component.component === 'string' ? ALLOWED.get(component.component) : undefined;
      if (allowed === undefined) return c;
      // A value outside a property's allowed list (e.g. Text "variant":"h2"
      // from older A2UI) falls back to the default instead of failing.
      const enums = ENUMS.get(component.component as string);
      const badEnum = (k: string): boolean => {
        const values = enums?.get(k);
        return values !== undefined && typeof component[k] === 'string' && !values.includes(component[k]);
      };
      const extra = Object.keys(component).filter((k) => !allowed.has(k) || badEnum(k));
      if (extra.length === 0) return c;
      const kept = Object.fromEntries(Object.entries(component).filter(([k]) => !extra.includes(k)));
      // An old heading variant keeps its emphasis as bold text.
      if (component.component === 'Text' && typeof component.variant === 'string' && /^h[1-6]$/.test(component.variant) && typeof kept.text === 'string') {
        return { ...kept, text: `**${kept.text.replace(/^\*\*|\*\*$/g, '')}**` };
      }
      ignored.push(...extra.map((k) => (badEnum(k) ? `${k} "${String(component[k])}"` : k) + ` (${String(component.id)})`));
      return kept;
    });
    return { ...message, [key]: { ...body, components } };
  });
  return { messages: out, ignored };
}
