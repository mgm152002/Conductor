import { responsiveSvg } from './svg-size';

// The pure half of Conductor's visual blocks, shared by the Mac renderer
// (src/renderer/lib/visuals.ts) and the phone server, which serves the same
// framed document to phones: sanitizing a model-supplied fragment and
// building the sandboxed frame's document with the assembly animation.

/**
 * Make a model-supplied fragment safe for a scriptless sandboxed frame.
 * Defence in depth — the frame also runs with no script permission and an
 * opaque origin — but nothing executable or external should survive:
 * script-bearing elements, event handlers, javascript: URLs, and external
 * resource references are removed. Inline styles and SVG stay.
 */
export function sanitizeVisualHtml(code: string): string {
  return code
    .replace(/<(script|iframe|object|embed|link|meta|base|form|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|iframe|object|embed|link|meta|base|form|input|button)\b[^>]*\/?>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:href|src|xlink:href)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')
    .replace(/\s(?:href|src|xlink:href)\s*=\s*("\s*(?:https?:)?\/\/[^"]*"|'\s*(?:https?:)?\/\/[^']*')/gi, '')
    .replace(/url\(\s*(?!['"]?data:)['"]?https?:[^)]*\)/gi, 'none')
    .trim();
}

const ASSEMBLY_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: transparent; }
  body { font-family: -apple-system, 'Segoe UI', system-ui, sans-serif; }
  .cv-root { padding: 10px; overflow: auto; overflow-wrap: anywhere; }
  .cv-root > svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
  @keyframes cv-in {
    from { opacity: 0; transform: translateY(10px) scale(0.96); }
  }
  @keyframes cv-fade {
    from { opacity: 0; }
  }
  .cv-root > * { animation: cv-in 0.45s cubic-bezier(0.22, 0.9, 0.3, 1) backwards; }
  .cv-root > *:nth-child(2) { animation-delay: 0.07s; }
  .cv-root > *:nth-child(3) { animation-delay: 0.14s; }
  .cv-root > *:nth-child(4) { animation-delay: 0.21s; }
  .cv-root > *:nth-child(5) { animation-delay: 0.28s; }
  .cv-root > *:nth-child(6) { animation-delay: 0.35s; }
  .cv-root > *:nth-child(n+7) { animation-delay: 0.42s; }
  .cv-root svg :where(path, circle, rect, line, polyline, polygon, ellipse, text, g):not(defs *, marker *, clipPath *, mask *, pattern *, symbol *) {
    animation: cv-fade 0.35s cubic-bezier(0.22, 0.9, 0.3, 1) backwards;
  }
  .cv-root svg :nth-child(2) { animation-delay: 0.05s; }
  .cv-root svg :nth-child(3) { animation-delay: 0.10s; }
  .cv-root svg :nth-child(4) { animation-delay: 0.15s; }
  .cv-root svg :nth-child(5) { animation-delay: 0.20s; }
  .cv-root svg :nth-child(6) { animation-delay: 0.25s; }
  .cv-root svg :nth-child(7) { animation-delay: 0.30s; }
  .cv-root svg :nth-child(8) { animation-delay: 0.35s; }
  .cv-root svg :nth-child(9) { animation-delay: 0.40s; }
  .cv-root svg :nth-child(10) { animation-delay: 0.45s; }
  .cv-root svg :nth-child(n+11) { animation-delay: 0.50s; }
  @media (prefers-reduced-motion: reduce) {
    .cv-root *, .cv-root svg * { animation: none !important; }
  }
`;

/** The full srcDoc for the sandboxed frame: our assembly styles + the fragment. */
export function buildVisualSrcDoc(code: string, dark: boolean, mode: 'chat' | 'file' | 'capture' = 'chat'): string {
  const fragment = responsiveSvg(sanitizeVisualHtml(code));
  const foreground = dark ? '#e6ede3' : '#1d2822';
  return `<!doctype html><html><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
  <style>
    :root { color-scheme: ${dark ? 'dark' : 'light'}; }
    html, body { overflow: ${mode === 'file' ? 'auto' : 'hidden'}; }
    body { margin: 0; }
    body { color: ${foreground}; }
    ${ASSEMBLY_CSS}
    ${mode === 'chat' ? '' : 'html, body { background: white; } .cv-root, .cv-root * { animation: none !important; }'}
  </style></head><body><div class="cv-root">${fragment}</div></body></html>`;
}
