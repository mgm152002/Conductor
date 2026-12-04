import { splitA2uiActionReply } from '@shared/a2ui';
import { chartSourceToSvg, chartToSvg } from '@shared/chart/draw';
import { chartRows, parseChartSpec } from '@shared/chart/spec';
import { buildVisualSrcDoc } from '@shared/visual-html';
import { parseVisualSpec, renderVisualTemplate } from '@shared/visual';
import { phoneMarkdown } from './phone-markdown';

// The phone web app is a tiny vanilla page with no chart, diagram or A2UI
// renderer, so the Mac prepares those blocks before replies leave it.
//
// With a visual registry (the phone server passes one), ```chart, ```html
// (also visual/diagram/svg) and ```mermaid blocks become ```conductor-visual
// fences naming a registered visual. The phone shows each in a sandboxed
// frame the server draws with the Mac's own code: the chart drawn for the
// phone's light or dark look, an HTML fragment sanitized and assembled the
// way the Mac does, a Mermaid diagram rendered by the Mermaid build the app
// ships. Charts also carry their data as a ```conductor-table fence. A block
// still streaming in becomes ```conductor-drawing, so the phone shows it
// being drawn instead of half its source.
//
// Without a registry a chart becomes a ready-drawn SVG image. An ```a2ui
// block (interactive UI that answers back to the agent) always becomes a
// short note, because the phone cannot send its actions.

const CHART = /```chart[^\S\r\n]*\r?\n([\s\S]*?)```/g;
const CHART_OPEN = /```chart[^\S\r\n]*\r?\n(?![\s\S]*```)[\s\S]*$/;
const DIAGRAM = /```(html|visual|diagram|svg|mermaid)[^\S\r\n]*\r?\n([\s\S]*?)(```|$)/g;
const A2UI = /```a2ui[^\S\r\n]*\r?\n[\s\S]*?(?:```|$)/g;

export const PHONE_A2UI_NOTE = 'This reply has an interactive form. Open the chat in Conductor on your Mac to respond to it.';

export type VisualKind = 'chart' | 'html' | 'mermaid';
export interface PhoneVisual { kind: VisualKind; code: string }
/** Stores a visual and returns the id the phone asks for it by. */
export type RegisterVisual = (kind: VisualKind, code: string) => string;

const fence = (lang: string, body: string): string => `\`\`\`${lang}\n${body}\n\`\`\``;

export function phoneVisuals(text: string, register?: RegisterVisual): string {
  if (!text.includes('```')) return text;
  let out = text.replace(CHART, (whole, source: string) => {
    if (register !== undefined) {
      const parsed = parseChartSpec(source);
      if (!parsed.ok) return whole;
      const { header, rows } = chartRows(parsed.chart);
      // Base64, so nothing in a label can close the fence.
      const table = Buffer.from(JSON.stringify({ title: parsed.chart.title ?? '', header, rows: rows.slice(0, 200) })).toString('base64');
      return `${fence('conductor-visual', `${register('chart', source)} chart`)}\n${fence('conductor-table', table)}`;
    }
    const svg = chartSourceToSvg(source);
    return svg === null ? whole : fence('conductor-image', `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  });
  if (register !== undefined) {
    out = out
      .replace(CHART_OPEN, fence('conductor-drawing', 'chart'))
      .replace(DIAGRAM, (_whole, lang: string, code: string, close: string) => {
        const kind: VisualKind = lang === 'mermaid' ? 'mermaid' : 'html';
        if (close === '' || code.trim() === '') return fence('conductor-drawing', kind === 'mermaid' ? 'diagram' : 'visual');
        return fence('conductor-visual', `${register(kind, code)} ${kind}`);
      });
  }
  return out.replace(A2UI, fence('conductor-note', PHONE_A2UI_NOTE));
}

/** A user's answer to interactive UI shows as its readable line, not the action JSON. */
export function phoneUserText(text: string): string {
  const { display, action } = splitA2uiActionReply(text);
  return action === null ? text : `${display} (form response)`;
}

/** Prepare a chat.get result's messages for the phone: visuals registered, replies rendered to HTML. */
export function phoneChatVisuals(value: unknown, register?: RegisterVisual): unknown {
  if (value === null || typeof value !== 'object') return value;
  const conversation = value as { messages?: unknown };
  if (!Array.isArray(conversation.messages)) return value;
  return {
    ...conversation,
    messages: conversation.messages.map((message: unknown) => {
      const m = message as { role?: unknown; content?: unknown };
      if (m === null || typeof m !== 'object' || typeof m.content !== 'string') return message;
      if (m.role !== 'assistant') return { ...m, content: phoneUserText(m.content) };
      const content = phoneVisuals(m.content, register);
      return { ...m, content, html: phoneMarkdown(content) };
    }),
  };
}

// ---- the framed document for one visual ------------------------------------------

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The Mac's Mermaid look (components/chat/MermaidDiagram.tsx). */
const MERMAID_VARS = {
  dark: { background: 'transparent', mainBkg: '#262b33', nodeBorder: '#8b94a3', primaryColor: '#262b33', primaryTextColor: '#e6ede3', secondaryColor: '#20242b', tertiaryColor: 'transparent', lineColor: '#9aa5b1', textColor: '#e6ede3' },
  light: { background: 'transparent', mainBkg: '#f1f4f6', nodeBorder: '#94a3b8', primaryColor: '#f1f4f6', primaryTextColor: '#1d2822', secondaryColor: '#e6ebee', tertiaryColor: 'transparent', lineColor: '#64748b', textColor: '#1d2822' },
};

/**
 * The page a phone's frame loads for a visual. Its only scripts carry the
 * nonce: one reports the content height to the phone (the frame is sandboxed
 * to an opaque origin, so a message is the only way out), and for Mermaid
 * the library and its render call. Anything left in the agent's markup
 * after sanitizing cannot run under that policy.
 */
export function visualDocument(id: string, visual: PhoneVisual, dark: boolean, nonce: string): string {
  const measure = `<script nonce="${nonce}">(()=>{const send=()=>parent.postMessage({cv:${JSON.stringify(id)},h:Math.ceil(document.documentElement.getBoundingClientRect().height)},'*');new ResizeObserver(send).observe(document.documentElement);addEventListener('load',send);send();})();</script>`;
  // Charts and Mermaid diagrams position their parts with transform
  // attributes, so they rise in as a whole; the Mac's piece-by-piece
  // assembly (CSS transforms on every element) is for HTML fragments only.
  const fg = dark ? '#e6ede3' : '#1d2822';
  const page = (body: string): string => `<!doctype html><html><head><meta charset="utf-8"><style>:root{color-scheme:${dark ? 'dark' : 'light'}}html,body{margin:0;background:transparent;overflow:hidden}body{font-family:-apple-system,'Segoe UI',system-ui,sans-serif;color:${fg}}`
    + `#d{padding:10px;display:flex;justify-content:center;animation:in .45s cubic-bezier(.22,.9,.3,1) both}#d svg{max-width:100%;height:auto;display:block}pre{white-space:pre-wrap;font:12px/1.5 ui-monospace,Menlo,monospace;margin:10px}`
    + `@keyframes in{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:none}}@media(prefers-reduced-motion:reduce){#d{animation:none}}</style></head><body>${body}${measure}</body></html>`;
  if (visual.kind === 'chart') {
    const parsed = parseChartSpec(visual.code);
    return page(parsed.ok ? `<div id="d">${chartToSvg(parsed.chart, dark).svg}</div>` : `<pre>${escapeHtml(visual.code)}</pre>`);
  }
  if (visual.kind === 'mermaid') {
    return page(`<div id="d"></div><pre id="src" hidden>${escapeHtml(visual.code)}</pre>`
      + `<script nonce="${nonce}" src="/v/mermaid.js"></script><script nonce="${nonce}">(async()=>{const code=document.getElementById('src').textContent;const box=document.getElementById('d');`
      + `try{mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'base',themeVariables:${JSON.stringify(dark ? MERMAID_VARS.dark : MERMAID_VARS.light)},fontFamily:'-apple-system, system-ui, sans-serif'});`
      + `const r=await mermaid.render('m'+Math.random().toString(36).slice(2),code);box.innerHTML=r.svg;}catch(e){document.getElementById('src').hidden=false;box.remove();}})();</script>`);
  }
  if (visual.code.trimStart().startsWith('{')) {
    const parsed = parseVisualSpec(visual.code);
    if (parsed.ok) {
      const rendered = renderVisualTemplate(parsed.value, dark);
      return rendered.format === 'svg'
        ? page(`<div id="d">${rendered.content}</div>`)
        : buildVisualSrcDoc(rendered.content, dark).replace('</body>', `${measure}</body>`);
    }
  }
  return buildVisualSrcDoc(visual.code, dark).replace('</body>', `${measure}</body>`);
}
