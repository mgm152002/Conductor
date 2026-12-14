import { existsSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  formatPdfWithMacos,
  recognizeImageWithMacos,
  type NativeVisionInvocation,
} from '../../../src/main/attachments/macos-vision';

const png = Buffer.from('89504e470d0a1a0a', 'hex');

describe('macOS native attachment formatting boundary', () => {
  it('returns rendered PDF pages and cleans every temporary file', async () => {
    let directory = '';
    const run = async (invocation: NativeVisionInvocation): Promise<void> => {
      directory = invocation.directory;
      writeFileSync(`${directory}/page-1.png`, png);
      writeFileSync(invocation.manifestPath, JSON.stringify({
        pageCount: 2,
        pages: [
          { pageNumber: 1, text: 'Native page one', imageFile: 'page-1.png' },
          { pageNumber: 2, text: 'Native page two' },
        ],
        truncated: false,
      }));
    };

    const result = await formatPdfWithMacos(Buffer.from('%PDF-1.7'), run);

    expect(result).toEqual({
      pageCount: 2,
      pages: [
        { pageNumber: 1, text: 'Native page one', dataUrl: `data:image/png;base64,${png.toString('base64')}` },
        { pageNumber: 2, text: 'Native page two' },
      ],
      truncated: false,
    });
    expect(existsSync(directory)).toBe(false);
  });

  it('redacts and caps native OCR text before returning it', async () => {
    const run = async (invocation: NativeVisionInvocation): Promise<void> => {
      writeFileSync(invocation.manifestPath, JSON.stringify({
        text: `${'x'.repeat(40_000)}\nAPI_KEY=secret-value`,
      }));
    };

    const text = await recognizeImageWithMacos(png, 'image/png', run);

    expect(text).toHaveLength(40_000);
    expect(text).not.toContain('secret-value');
  });

  it('keeps visually rendered pages past page 12 even after the 40k text budget is exhausted', async () => {
    const jpeg = Buffer.from('ffd8ffe0', 'hex');
    const run = async (invocation: NativeVisionInvocation): Promise<void> => {
      expect(invocation.renderPages).toBe(true);
      const pages = Array.from({ length: 28 }, (_, index) => {
        const pageNumber = index + 1;
        const ext = pageNumber % 2 === 0 ? 'jpg' : 'png';
        const imageFile = `page-${pageNumber}.${ext}`;
        writeFileSync(`${invocation.directory}/${imageFile}`, ext === 'jpg' ? jpeg : png);
        return { pageNumber, text: 'a'.repeat(3_000), imageFile };
      });
      writeFileSync(invocation.manifestPath, JSON.stringify({
        pageCount: 28,
        pages,
        truncated: false,
      }));
    };

    const result = await formatPdfWithMacos(Buffer.from('%PDF-1.7'), run);

    expect(result).not.toBeNull();
    expect(result!.pageCount).toBe(28);
    expect(result!.pages).toHaveLength(28);
    expect(result!.pages[12]?.dataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(result!.pages[27]?.dataUrl).toBe(`data:image/jpeg;base64,${jpeg.toString('base64')}`);
    expect(result!.pages.reduce((sum, page) => sum + page.text.length, 0)).toBe(40_000);
    expect(result!.truncated).toBe(true);
  });

  it('skips visual pages and stops at the text budget when renderPages is false', async () => {
    const run = async (invocation: NativeVisionInvocation): Promise<void> => {
      expect(invocation.renderPages).toBe(false);
      writeFileSync(invocation.manifestPath, JSON.stringify({
        pageCount: 4,
        pages: [
          { pageNumber: 1, text: 'x'.repeat(25_000) },
          { pageNumber: 2, text: 'y'.repeat(25_000) },
          { pageNumber: 3, text: 'z'.repeat(1_000) },
          { pageNumber: 4, text: 'w'.repeat(1_000) },
        ],
        truncated: false,
      }));
    };

    const result = await formatPdfWithMacos(Buffer.from('%PDF-1.7'), run, { renderPages: false });

    expect(result).not.toBeNull();
    expect(result!.pages.map((page) => page.text.length)).toEqual([25_000, 15_000]);
    expect(result!.truncated).toBe(true);
  });

  it('returns null instead of leaking native runner failures', async () => {
    const fail = async (): Promise<void> => { throw Object.assign(new Error('/private/path API_KEY=secret'), { code: 'ETIMEDOUT' }); };

    await expect(formatPdfWithMacos(Buffer.from('%PDF-1.7'), fail)).resolves.toBeNull();
    await expect(recognizeImageWithMacos(png, 'image/png', fail)).resolves.toBeUndefined();
  });
});
