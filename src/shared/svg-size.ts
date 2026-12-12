// Only the outer SVG defines the viewport. Child rects, icons and masks
// frequently have their own width, height and even nested viewBoxes.
export function svgViewport(source: string): { width: number; height: number; hasViewBox: boolean } | null {
  const tag = /<svg\b[^>]*>/i.exec(source)?.[0];
  if (!tag) return null;
  const box = /\sviewBox\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.trim().split(/[\s,]+/).map(Number);
  const hasViewBox = box?.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0;
  const width = Number(/\swidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(tag)?.[1]);
  const height = Number(/\sheight\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(tag)?.[1]);
  const w = Number.isFinite(width) && width > 0 ? width : undefined;
  const h = Number.isFinite(height) && height > 0 ? height : undefined;
  if (hasViewBox) {
    const ratio = box[2]! / box[3]!;
    return { width: w ?? (h ? h * ratio : box[2]!), height: h ?? (w ? w / ratio : box[3]!), hasViewBox };
  }
  return w && h ? { width: w, height: h, hasViewBox: false } : null;
}

/** A fixed-size drawing needs a viewBox before it can scale into a smaller panel. */
export function responsiveSvg(source: string): string {
  return source.replace(/<svg\b[^>]*>/i, (tag) => {
    const size = svgViewport(tag);
    if (!size || size.hasViewBox || /\sviewBox\s*=/i.test(tag)) return tag;
    return tag.replace(/^<svg/i, `<svg viewBox="0 0 ${size.width} ${size.height}"`);
  });
}
