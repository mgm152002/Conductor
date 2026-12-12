import { chartSourceToSvg } from '@shared/chart/draw';
import { ArtifactImageDataSchema, normalizeSpec, type ArtifactImageData, type GeneratedArtifactSpec } from '@shared/generated-artifacts';
import { parseVisualSpec, renderVisualTemplate, type VisualTemplateConfig } from '@shared/visual';

type Rasterize = (fragment: string, kind: GeneratedArtifactSpec['kind']) => Promise<ArtifactImageData>;

/** Replace visual fences with image references before the spec crosses IPC.
 * A failed diagram must never prevent the rest of the file from opening. */
export async function prepareSpec(input: GeneratedArtifactSpec, rasterize: Rasterize, mermaid: (code: string) => Promise<string>, templates?: readonly VisualTemplateConfig[]) {
  const spec = normalizeSpec(input);
  const images: Record<string, ArtifactImageData> = {};
  let missing = 0;
  let missingReason: string | undefined;

  async function embed(id: string, language: string, code: string): Promise<boolean> {
    try {
      let fragment = code.trim();
      if (language === 'mermaid') fragment = await mermaid(code);
      if (language === 'chart') fragment = chartSourceToSvg(code) ?? '';
      if ((language === 'visual' || language === 'diagram') && !fragment.startsWith('<')) {
        const parsed = parseVisualSpec(code, templates);
        if (!parsed.ok) throw new Error(parsed.error);
        fragment = renderVisualTemplate(parsed.value, false).content;
      }
      if (!fragment.startsWith('<')) throw new Error('Invalid diagram');
      const image = await rasterize(fragment, spec.kind);
      if (!ArtifactImageDataSchema.safeParse(image).success) throw new Error('Diagram exceeds the image size limit');
      images[id] = image;
      return true;
    } catch (error) {
      missing++;
      missingReason ??= error instanceof Error ? error.message : 'Render failed';
      return false;
    }
  }

  const slides = spec.slides ?? [];
  let content = spec.content ?? '';
  for (const [index, slide] of slides.entries()) {
    if (!slide.svg) continue;
    const id = `slide-${index}`;
    if (!await embed(id, 'svg', slide.svg)) continue;
    slide.imageId = id;
    if (spec.kind === 'presentation') continue;
    const marker = `[[conductor-image:${id}]]`;
    if (content.includes(marker)) continue;
    const heading = [...content.matchAll(/^#{1,6}\s+(.+)$/gm)].find((match) => match[1]?.trim() === slide.title);
    const at = heading ? heading.index + heading[0].length : content.length;
    content = `${content.slice(0, at)}\n\n${marker}\n${content.slice(at)}`;
  }
  if (spec.kind !== 'presentation') {
    const fence = /```(svg|html|visual|diagram|chart|mermaid)[^\S\r\n]*\r?\n([\s\S]*?)```/gi;
    let rebuilt = '';
    let last = 0;
    let count = 0;
    for (const match of content.matchAll(fence)) {
      const id = `img-${count}`;
      if (!await embed(id, match[1]!.toLowerCase(), match[2] ?? '')) continue;
      count++;
      rebuilt += content.slice(last, match.index) + `\n[[conductor-image:${id}]]\n`;
      last = match.index + match[0].length;
    }
    content = rebuilt + content.slice(last);
  }
  return { spec: normalizeSpec({ ...spec, slides, content }), images, missing, missingReason };
}
