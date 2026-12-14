import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_OUTPUT_INSTRUCTION, NATIVE_ARTIFACT_OUTPUT_INSTRUCTION, artifactOutputInstruction,
  GeneratedArtifactSpecSchema, hasArtifactBlock, hasDeliveredFileLink, parseArtifactSpec, requestedArtifactKind, splitArtifactBlocks, synthesizeSpec,
} from '@shared/generated-artifacts';
import { promptParts } from '@main/adapters/gated-agent-adapter';
import { buildObjectiveLaunch } from '@main/adapters/objective-cli-adapter';
import { generateArtifactFile } from '@main/artifacts/generate-artifact';
import { fileMimeType, listZipEntries, previewFile } from '@main/artifacts/file-preview';

describe('artifact specs (any agent, both modes)', () => {
  it('parses an artifact block out of a reply and keeps the prose', () => {
    const reply = 'Here you go.\n```artifact\n{"kind":"pdf","title":"Expense Report","content":"# Totals\\n- Taxi 40"}\n```';
    const segments = splitArtifactBlocks(reply);
    expect(hasArtifactBlock(reply)).toBe(true);
    expect(segments[0]).toMatchObject({ type: 'markdown' });
    expect(segments[1]).toMatchObject({ type: 'artifact', complete: true, spec: { kind: 'pdf', title: 'Expense Report' } });
  });

  it('repairs artifact JSON with literal newlines inside the content string', () => {
    // The screenshot failure: agents emit real newlines in "content",
    // which strict JSON.parse rejects.
    const reply = 'Here is the document.\n```artifact\n{"kind":"document","title":"Architecture","content":"# Overview\n\n## 8. Operations\n- Dev: npm run dev\n- Gates: npm test"}\n```';
    const segment = splitArtifactBlocks(reply)[1];
    expect(segment).toMatchObject({ type: 'artifact', complete: true });
    if (segment?.type !== 'artifact') throw new Error('expected artifact');
    expect(segment.spec).toMatchObject({ kind: 'document', title: 'Architecture' });
    expect(segment.spec?.content).toContain('## 8. Operations');
    expect(generateArtifactFile(segment.spec!).fileName).toBe('architecture.docx');
  });

  it('handles JSON on the fence line, longer fences, and trailing commas', () => {
    const sameLine = splitArtifactBlocks('```artifact {"kind":"pdf","title":"One Line","content":"# Hi",}\n```');
    expect(sameLine[0]).toMatchObject({ type: 'artifact', complete: true, spec: { kind: 'pdf', title: 'One Line' } });
    const longer = splitArtifactBlocks('````artifact\n{"kind":"pdf","title":"Fenced","content":"```\ncode\n```"}\n````');
    expect(longer[0]).toMatchObject({ type: 'artifact', complete: true, spec: { title: 'Fenced' } });
    const oneLine = splitArtifactBlocks('```artifact {"kind":"pdf","title":"Single","content":"# Hi"} ```\nAfter the file.');
    expect(oneLine[0]).toMatchObject({ type: 'artifact', complete: true, spec: { title: 'Single' } });
    expect(oneLine[1]).toMatchObject({ type: 'markdown', text: 'After the file.' });
  });

  it('salvages a spec from an artifact block that is not valid JSON at all', () => {
    const reply = '```artifact\n{"kind": "pdf", "title": "Notes", "content": "He said "hello" and left"}\n```';
    const segment = splitArtifactBlocks(reply)[0];
    if (segment?.type !== 'artifact') throw new Error('expected artifact');
    expect(segment.spec).not.toBeNull();
    expect(segment.spec?.kind).toBe('pdf');
    expect(segment.spec?.content ?? '').toContain('hello');
    expect(generateArtifactFile(segment.spec!).fileName).toBe('notes.pdf');
  });

  it('salvages an unclosed block (agent output cut off) once the turn ends', () => {
    const reply = 'Full document below.\n```artifact\n{"kind":"document","title":"Architecture","content":"# Overview\nFull text here';
    const segment = splitArtifactBlocks(reply)[1];
    if (segment?.type !== 'artifact') throw new Error('expected artifact');
    expect(segment.complete).toBe(false);
    // The renderer treats a finished turn's unclosed block as complete and
    // generates from this salvaged spec instead of spinning forever.
    expect(segment.spec).toMatchObject({ kind: 'document', title: 'Architecture' });
    expect(generateArtifactFile(segment.spec!).fileName).toBe('architecture.docx');
  });

  it('marks a still-streaming block incomplete and rejects invalid specs', () => {
    expect(splitArtifactBlocks('```artifact\n{"kind":"pdf"')[0]).toMatchObject({ type: 'artifact', complete: false, spec: null });
    expect(parseArtifactSpec('{"kind":"exe","title":"x"}')).toBeNull();
    expect(parseArtifactSpec('not json')).toBeNull();
  });

  it('clamps a long real-world reply so the synthesized spec always passes IPC validation', () => {
    // Regression: an architecture explanation converted to a document failed
    // with "Payload failed validation" — long bullets/body/content overshot
    // the schema caps.
    const longBullet = `- ${'a very detailed component description '.repeat(120)}`;
    const longBody = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ${'explaining a subsystem in depth '.repeat(30)}`).join('\n');
    const reply = `# ${'Architecture '.repeat(30)}\n${longBullet}\n${longBody}`;
    const spec = synthesizeSpec('document', 'convert the previous architecture diagram into a document', reply);
    expect(GeneratedArtifactSpecSchema.safeParse(spec).success).toBe(true);
    const file = generateArtifactFile(spec);
    expect(Buffer.from(file.dataBase64, 'base64').subarray(0, 2).toString()).toBe('PK');
  });

  it('coerces agent specs with extra keys or oversized fields instead of discarding them', () => {
    const spec = parseArtifactSpec(JSON.stringify({
      kind: 'document', title: 'Conductor Architecture', filename: 'extra-key.docx',
      slides: [{ title: 'Overview', bullets: ['x'.repeat(5_000), ''], body: 'y'.repeat(20_000) }],
    }));
    expect(spec).not.toBeNull();
    expect(GeneratedArtifactSpecSchema.safeParse(spec).success).toBe(true);
  });

  it('detects the requested deliverable and synthesizes a spec from plain replies', () => {
    expect(requestedArtifactKind('create a pdf of this')).toBe('pdf');
    expect(requestedArtifactKind('make me a presentation about bees')).toBe('presentation');
    expect(requestedArtifactKind('generate a video explaining tides')).toBe('video');
    expect(requestedArtifactKind('write a report as a document')).toBe('document');
    expect(requestedArtifactKind('what is the capital of France?')).toBeNull();
    const spec = synthesizeSpec('presentation', 'make a presentation about bees', '# Bees\n- They pollinate');
    expect(spec.slides?.[0]).toMatchObject({ title: 'Bees', bullets: ['They pollinate'] });
  });
});

describe('generateArtifactFile', () => {
  it('renders a real PDF', () => {
    const file = generateArtifactFile({ kind: 'pdf', title: 'Expense Report', content: '# Totals\n- Taxi 40\n- Hotel 120' });
    expect(file.fileName).toBe('expense-report.pdf');
    expect(file.mimeType).toBe('application/pdf');
    const bytes = Buffer.from(file.dataBase64, 'base64');
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.toString('latin1')).toContain('Expense Report');
    expect(file.sizeBytes).toBe(bytes.length);
  });

  it('renders a DOCX (OOXML zip with the document text)', () => {
    const file = generateArtifactFile({ kind: 'document', title: 'Memo', content: '# Hi\nBody text here' });
    expect(file.fileName).toBe('memo.docx');
    const bytes = Buffer.from(file.dataBase64, 'base64');
    expect(bytes.subarray(0, 2).toString()).toBe('PK');
    // Entries are deflated, but part names stay readable in the zip listing.
    expect(bytes.toString('latin1')).toContain('word/document.xml');
  });

  it('renders a PPTX with one slide part per slide', () => {
    const file = generateArtifactFile({
      kind: 'presentation', title: 'Bees',
      slides: [{ title: 'Intro', bullets: ['One'] }, { title: 'End', bullets: ['Two'] }],
    });
    expect(file.fileName).toBe('bees.pptx');
    const bytes = Buffer.from(file.dataBase64, 'base64');
    expect(bytes.subarray(0, 2).toString()).toBe('PK');
    expect(bytes.toString('latin1')).toContain('ppt/slides/slide2.xml');
  });

  it('formats markdown in PDFs: styled fonts, no raw markdown markers', () => {
    const file = generateArtifactFile({
      kind: 'pdf', title: 'Report',
      content: '# Report\nIntro with **bold** and `code`.\n## Findings\n- First **key** point\n```\nconst x = 1;\n```\n| Name | Value |\n|---|---|\n| Alpha | 10 |',
    });
    const text = Buffer.from(file.dataBase64, 'base64').toString('latin1');
    expect(text).toContain('/Helvetica-Bold');
    expect(text).toContain('/Courier');
    expect(text).toContain('Findings');
    expect(text).toContain('Alpha');
    expect(text).not.toContain('**bold**');
    expect(text).not.toContain('|---|');
  });

  it('keeps pseudocode visible and preserves its indentation and spacing', () => {
    const body = '    ' + 'doSomething '.repeat(8) + '# explanatory note';
    const file = generateArtifactFile({
      kind: 'pdf', title: 'Booking flow',
      content: `\`\`\`text\nif allowed:\n    save()    # persist\n${body}\n\`\`\``,
    });
    const text = Buffer.from(file.dataBase64, 'base64').toString('latin1');
    expect(text).toMatch(/0\.94 g .* re f 0 g/);
    expect(text).toContain('(    save\\(\\)    # persist) Tj');
    expect(text).toContain('(      doSomething # explanatory note) Tj');
  });

  it('keeps hard line breaks and avoids repeating an equivalent document title', () => {
    const file = generateArtifactFile({
      kind: 'pdf', title: 'Architecture & flows',
      content: '# Architecture and flows\n**Course:** Software Engineering  \n**Team:** StayNest',
    });
    const text = Buffer.from(file.dataBase64, 'base64').toString('latin1');
    expect(text).not.toContain('(Architecture and flows)');
    expect(text).toContain('(Course:) Tj /F1 11 Tf ( Software Engineering) Tj ET');
    expect(text).toContain('(Team:) Tj /F1 11 Tf ( StayNest) Tj ET');
  });

  it('advances styled text continuously and wraps long table cell contents', () => {
    const identifier = 'X'.repeat(110);
    const file = generateArtifactFile({
      kind: 'pdf', title: 'Booking — report',
      content: `Before **WWWW**\u2014after.\n\n| Component | Role |\n|---|---|\n| ${identifier} | Description |`,
    });
    const text = Buffer.from(file.dataBase64, 'base64').toString('latin1');
    expect(text).toMatch(/\(Before \) Tj \/F2 11 Tf \(WWWW\) Tj \/F1 11 Tf \(\\227after\.\) Tj/);
    expect(text).not.toContain(identifier);
    expect([...text.matchAll(/\((X+)\) Tj/g)].map((part) => part[1]).join('')).toBe(identifier);
  });

  it('embeds raster images in PDF, DOCX, and PPTX', () => {
    const png = { dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', width: 1, height: 1 };
    const jpeg = { dataBase64: '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwEf/9k=', width: 1, height: 1 };
    const pdf = generateArtifactFile(
      { kind: 'pdf', title: 'With Diagram', content: '# With Diagram\nBefore\n[[conductor-image:img-0]]\nAfter' },
      { 'img-0': jpeg },
    );
    const pdfBytes = Buffer.from(pdf.dataBase64, 'base64');
    expect(pdfBytes.toString('latin1')).toContain('/DCTDecode');
    expect(pdfBytes.toString('latin1')).toContain('/XObject');

    const tallPdf = generateArtifactFile(
      { kind: 'pdf', title: 'Tall Diagram', content: '[[conductor-image:img-0]]' },
      { 'img-0': { ...jpeg, width: 400, height: 800 } },
    );
    expect(Buffer.from(tallPdf.dataBase64, 'base64').toString('latin1')).toMatch(/q 165 0 0 330 56 .*\/Im1 Do Q/);

    const docx = generateArtifactFile(
      { kind: 'document', title: 'With Diagram', content: '# With Diagram\n[[conductor-image:img-0]]' },
      { 'img-0': png },
    );
    expect(Buffer.from(docx.dataBase64, 'base64').toString('latin1')).toContain('word/media/image1.png');

    const pptx = generateArtifactFile(
      { kind: 'presentation', title: 'Deck', slides: [{ title: 'Flow', bullets: ['One'], svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' , imageId: 'slide-0' }] },
      { 'slide-0': png },
    );
    expect(Buffer.from(pptx.dataBase64, 'base64').toString('latin1')).toContain('ppt/media/image1.png');
  });

  it('keeps slide SVGs in the parsed spec for the renderer to rasterize', () => {
    const spec = parseArtifactSpec('{"kind":"presentation","title":"Deck","slides":[{"title":"Flow","bullets":[],"svg":"<svg xmlns=\\"http://www.w3.org/2000/svg\\"><rect/></svg>"}]}');
    expect(spec?.slides?.[0]?.svg).toContain('<rect/>');
  });

  it('refuses video (rendered by the in-chat player, not the file service)', () => {
    expect(() => generateArtifactFile({ kind: 'video', title: 'Tides', slides: [{ title: 'Moon', bullets: [] }] }))
      .toThrow(/player/);
  });

  it('delivers markdown and plain text files exactly as written', () => {
    const md = generateArtifactFile({ kind: 'markdown', title: 'Release Notes', content: '# Notes\n\n- one\n```svg\n<svg/>\n```' });
    expect(md).toMatchObject({ fileName: 'release-notes.md', mimeType: 'text/markdown' });
    expect(Buffer.from(md.dataBase64, 'base64').toString('utf8')).toBe('# Notes\n\n- one\n```svg\n<svg/>\n```');

    const csv = generateArtifactFile({ kind: 'file', title: 'Sales', fileName: '../../etc/sales.csv', content: 'a,b\n1,2\n' });
    expect(csv).toMatchObject({ fileName: 'sales.csv', mimeType: 'text/csv' });
    expect(Buffer.from(csv.dataBase64, 'base64').toString('utf8')).toBe('a,b\n1,2\n');
    expect(generateArtifactFile({ kind: 'file', title: 'Read Me', content: 'hi' }).fileName).toBe('read-me.txt');
  });

  it('builds a real zip from the spec files, with safe relative paths', () => {
    const spec = parseArtifactSpec('{"kind":"zip","title":"Starter","files":[{"path":"src/index.ts","content":"export {};"},{"path":"../../outside.txt","content":"x"},{"path":"/abs/readme.md","content":"# Hi"},{"path":"src/index.ts","content":"dup"}]}');
    expect(spec?.files?.map((file) => file.path)).toEqual(['src/index.ts', 'outside.txt', 'abs/readme.md']);
    const file = generateArtifactFile(spec!);
    expect(file).toMatchObject({ fileName: 'starter.zip', mimeType: 'application/zip' });
    const bytes = Buffer.from(file.dataBase64, 'base64');
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    const listing = listZipEntries(bytes);
    expect(listing?.entries).toEqual([
      { path: 'src/index.ts', sizeBytes: 10, directory: false },
      { path: 'outside.txt', sizeBytes: 1, directory: false },
      { path: 'abs/readme.md', sizeBytes: 4, directory: false },
    ]);
    expect(() => generateArtifactFile({ kind: 'zip', title: 'Empty', files: [] })).toThrow(/no files/);
    expect(GeneratedArtifactSpecSchema.safeParse(spec).success).toBe(true);
  });

  it('asks for a markdown file when the request names one', () => {
    expect(requestedArtifactKind('give me the plan as a markdown file')).toBe('markdown');
    expect(requestedArtifactKind('write NOTES.md for this')).toBe('markdown');
    expect(requestedArtifactKind('explain markdown tables')).toBeNull();
  });

  it('ignores prompts that merely reference existing slides, PDFs, videos, or files', () => {
    expect(requestedArtifactKind('see all the lecture slides, study guide and midterm and give me practice questions')).toBeNull();
    expect(requestedArtifactKind('read these pdfs and summarize chapter 3')).toBeNull();
    expect(requestedArtifactKind('summarize README.md')).toBeNull();
    expect(requestedArtifactKind('write a test for the document parser')).toBeNull();
    expect(requestedArtifactKind('explain this video clip')).toBeNull();
    expect(requestedArtifactKind('see all the lecture slides and create a pdf')).toBe('pdf');
    expect(requestedArtifactKind('make a practice exam pdf from the lecture slides')).toBe('pdf');
    expect(requestedArtifactKind('turn these notes into slides')).toBe('presentation');
  });

  it('recognizes Codex file citations and local file links as already delivered files', () => {
    expect(hasDeliveredFileLink(
      'Done.\n\n:codex-file-citation{path="/Users/manoj/Desktop/Cmpe272/output/pdf/CMPE-272-Final-Exam-Practice.pdf" purpose="output"}',
    )).toBe(true);
    expect(hasDeliveredFileLink('Saved [Practice.pdf](file:///Users/manoj/Desktop/Practice.pdf)')).toBe(true);
    expect(hasDeliveredFileLink('Saved [Practice.pdf](/Users/manoj/Desktop/Practice.pdf)')).toBe(true);
    expect(hasDeliveredFileLink('Saved [Final Exam.pdf](<file:///Users/manoj/Desktop/My Folder/Final Exam.pdf>)')).toBe(true);
    expect(hasDeliveredFileLink('Here is a plain summary with no file.')).toBe(false);
  });

  it('instructs writable CLIs to write files with their own tools and link them, keeping artifact blocks for read-only sessions', () => {
    expect(artifactOutputInstruction({ canWriteFiles: true })).toBe(NATIVE_ARTIFACT_OUTPUT_INSTRUCTION);
    expect(artifactOutputInstruction({ canWriteFiles: false })).toBe(ARTIFACT_OUTPUT_INSTRUCTION);
    expect(artifactOutputInstruction()).toBe(ARTIFACT_OUTPUT_INSTRUCTION);

    const writablePrompt = promptParts({ objective: 'Create a PDF', rootPath: '/tmp/proj', mode: 'assisted_execution' }).header;
    expect(writablePrompt).toContain('use your own file-writing and command/scripting tools');
    expect(writablePrompt).toContain('Do NOT emit a fenced ```artifact JSON block');

    const readOnlyPrompt = promptParts({ objective: 'Create a PDF', rootPath: '/tmp/proj', mode: 'read_only' }).header;
    expect(readOnlyPrompt).toContain('End your reply with one fenced code block with language "artifact"');

    const chatPrompt = promptParts({ objective: 'Create a PDF', rootPath: '/tmp/chat', mode: 'assisted_execution', conversationOnly: true }).header;
    expect(chatPrompt).toContain('End your reply with one fenced code block with language "artifact"');

    const codexWork = buildObjectiveLaunch('codex', { objective: 'Create a PDF', rootPath: '/tmp/proj', mode: 'trusted_automation' });
    expect(codexWork.stdin).toContain('use your own file-writing and command/scripting tools');
    const codexReadOnly = buildObjectiveLaunch('codex', { objective: 'Create a PDF', rootPath: '/tmp/proj', mode: 'read_only' });
    expect(codexReadOnly.stdin).toContain('End your reply with one fenced code block with language "artifact"');
  });
});

describe('file preview for the in-app viewer', () => {
  it('lists an archive, renders markdown and text, and declines unknown binaries', async () => {
    const zip = generateArtifactFile({ kind: 'zip', title: 'Bundle', files: [{ path: 'a.txt', content: 'hello' }] });
    const archive = await previewFile(zip.fileName, Buffer.from(zip.dataBase64, 'base64'));
    expect(archive).toMatchObject({ format: 'archive', entryCount: 1, totalBytes: 5, truncated: false });

    expect(await previewFile('notes.md', Buffer.from('# Title\n'))).toMatchObject({ format: 'markdown', markdown: '# Title\n' });
    expect(await previewFile('data.csv', Buffer.from('a,b\n'))).toMatchObject({ format: 'text', text: 'a,b\n' });
    expect(await previewFile('blob.bin', Buffer.from([0, 1, 2, 3, 255]))).toMatchObject({ format: 'unsupported' });
    expect(listZipEntries(Buffer.from('not a zip at all, just some text'))).toBeNull();
  });

  it('shows a generated Word document as formatted text', async () => {
    const docx = generateArtifactFile({ kind: 'document', title: 'Plan', content: '## Goals\n- Ship it' });
    const preview = await previewFile(docx.fileName, Buffer.from(docx.dataBase64, 'base64'));
    expect(preview.format).toBe('markdown');
    if (preview.format !== 'markdown') throw new Error('expected markdown');
    expect(preview.markdown).toContain('Goals');
    expect(preview.markdown).toContain('Ship it');
    expect(fileMimeType('deck.pptx', Buffer.from(generateArtifactFile({ kind: 'presentation', title: 'D', slides: [{ title: 'S', bullets: [] }] }).dataBase64, 'base64')))
      .toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation');
  });
});

describe('Office file fidelity', () => {
  const png = { dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', width: 1, height: 1 };

  it('keeps repeated embedded pictures in their original positions in Word previews', async () => {
    const doc = generateArtifactFile({
      kind: 'document', title: 'Review', content: 'Before\n[[conductor-image:fig]]\nBetween\n[[conductor-image:fig]]\nAfter',
    }, { fig: png });
    const result = await previewFile(doc.fileName, Buffer.from(doc.dataBase64, 'base64'));
    expect(result.format).toBe('markdown');
    if (result.format !== 'markdown') return;
    expect(result.markdown).toMatch(/Before[\s\S]*embedded-image-0[\s\S]*Between[\s\S]*embedded-image-1[\s\S]*After/);
    expect(result.embeddedImages).toEqual(Array(2).fill(`data:image/png;base64,${png.dataBase64}`));
  });

  it('uses real bullets and the preview order in exported slides', async () => {
    const { listZipEntries, readZipEntry } = await import('@main/attachments/zip-reader');
    const file = generateArtifactFile({ kind: 'presentation', title: 'Review', slides: [
      { title: '**Progress**', body: 'Milestones', bullets: ['Testing', 'Launch'] },
    ] });
    const bytes = Buffer.from(file.dataBase64, 'base64');
    const entry = listZipEntries(bytes)!.entries.find((item) => item.path === 'ppt/slides/slide1.xml')!;
    const xml = readZipEntry(bytes, entry, 100_000)!.toString();
    expect(xml).toMatch(/>Progress<.*>Milestones<.*>Testing<.*>Launch</);
    expect(xml.match(/<a:buChar/g)).toHaveLength(2);
    expect(xml).toContain('<a:normAutofit/>');
  });
});
