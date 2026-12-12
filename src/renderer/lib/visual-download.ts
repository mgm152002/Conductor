// Shared "hand the visual back as a file" helpers for chart exports.

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => { URL.revokeObjectURL(url); }, 1_000);
}

/** Rasterize a standalone SVG at 2x and download it; resolves false on failure. */
export function downloadSvgAsPng(name: string, svg: string, width: number, height: number): Promise<boolean> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const image = new Image();
    const fail = (): void => { URL.revokeObjectURL(url); resolve(false); };
    image.onload = () => {
      try {
        const scale = Math.min(2, 8192 / width, 8192 / height, Math.sqrt(16_000_000 / (width * height)));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext('2d');
        if (ctx === null) { fail(); return; }
        ctx.scale(scale, scale);
        ctx.drawImage(image, 0, 0, width, height);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(url);
          if (blob === null) { resolve(false); return; }
          downloadBlob(name, blob);
          resolve(true);
        }, 'image/png');
      } catch {
        fail();
      }
    };
    image.onerror = fail;
    image.src = url;
  });
}
