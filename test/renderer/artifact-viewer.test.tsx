// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Markdown } from '../../src/renderer/components/chat/Markdown';
import { FilePreviewBody } from '../../src/renderer/components/chat/FileViewer';
import { ArtifactPanel } from '../../src/renderer/components/chat/GeneratedArtifact';
import { useArtifactPanel } from '../../src/renderer/hooks/useArtifactPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const attachment = { id: 'file', name: 'notes.html', mimeType: 'text/html', kind: 'text' as const, sizeBytes: 45 };
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

function PanelTrigger({ name }: { name: string }) {
  const [open, setOpen] = useArtifactPanel();
  return <>
    <button aria-expanded={open} onClick={() => { setOpen(!open); }}>{name}</button>
    {open && <ArtifactPanel title={name} meta="File" icon={null} onClose={() => { setOpen(false); }}>{name}</ArtifactPanel>}
  </>;
}

describe('artifact viewer', () => {
  it('replaces the active panel and dismisses it with Escape', async () => {
    await act(async () => { root.render(<><PanelTrigger name="First" /><PanelTrigger name="Second" /></>); });
    const [first, second] = container.querySelectorAll('button');
    await act(async () => { first!.click(); });
    await act(async () => { second!.click(); });
    expect(document.querySelectorAll('aside')).toHaveLength(1);
    expect(document.querySelector('aside h2')?.textContent).toBe('Second');
    expect(first!.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(document.querySelector('aside')).toBeNull();
  });

  it('previews complete HTML in a scriptless sandbox and preserves the source', async () => {
    const preview = { attachment, format: 'text' as const, text: '<h1>Plan</h1><script>run()</script>', truncated: false };
    await act(async () => { root.render(<FilePreviewBody preview={preview} fileName="notes.html" />); });
    const frame = container.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).not.toContain('run()');
    await act(async () => { container.querySelectorAll('button')[1]!.click(); });
    expect(container.querySelector('pre')?.textContent).toBe(preview.text);
    await act(async () => { root.render(<FilePreviewBody preview={{ ...preview, truncated: true }} fileName="partial.html" />); });
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('resolves embedded Word pictures even in long Markdown previews', async () => {
    const src = 'data:image/png;base64,YQ==';
    const text = 'Paragraph '.repeat(35) + '\n\n![Diagram](embedded-image-0)\n\nEnd';
    await act(async () => { root.render(<Markdown text={text} embeddedImages={[src]} />); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe(src);
  });

  it('zooms extracted PDF text along with the page images', async () => {
    const preview = { attachment, format: 'pdf' as const, pageCount: 2, truncated: false, pages: [
      { pageNumber: 1, dataUrl: 'data:image/png;base64,YQ==', text: 'One' }, { pageNumber: 2, text: 'Two' },
    ] };
    await act(async () => { root.render(<FilePreviewBody preview={preview} fileName="notes.pdf" />); });
    const text = container.querySelector('pre')!;
    const before = parseFloat(text.style.fontSize);
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click(); });
    expect(container.querySelector('img')!.style.width).toBe('125%');
    expect(parseFloat(text.style.fontSize)).toBeGreaterThan(before);
  });
});
