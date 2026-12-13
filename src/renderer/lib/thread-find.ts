// Work-thread find-in-conversation engine.
//
// Walks visible text nodes inside `[data-turn]` elements of the active
// conversation container, builds DOM `Range` objects for every case-insensitive
// occurrence (including phrases split across inline Markdown formatting like
// `<strong>` or `<code>`), highlights them via the CSS Custom Highlight API
// without mutating React's DOM, and scrolls the active occurrence into view.

export const FIND_HIGHLIGHT_ALL = 'thread-find';
export const FIND_HIGHLIGHT_CURRENT = 'thread-find-current';

export interface FindMatch {
  turn: HTMLElement;
  range: Range;
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION']);
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HGROUP', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE',
  'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

function isVisibleTextNode(node: Text, stopAt: HTMLElement): boolean {
  if (!node.data) return false;
  let el = node.parentElement;
  while (el && el !== stopAt) {
    if (SKIP_TAGS.has(el.tagName)) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.classList.contains('hidden')) return false;
    el = el.parentElement;
  }
  return true;
}

function closestBlock(node: Node, stopAt: HTMLElement): HTMLElement {
  let el = node.parentElement;
  while (el && el !== stopAt) {
    if (BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return stopAt;
}

function collectTurnMatches(turn: HTMLElement, needleLower: string): FindMatch[] {
  const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let text = '';
  let prevBlock: HTMLElement | null = null;

  let current = walker.nextNode();
  while (current !== null) {
    const textNode = current as Text;
    if (isVisibleTextNode(textNode, turn)) {
      const block = closestBlock(textNode, turn);
      if (prevBlock !== null && block !== prevBlock) {
        // Insert a non-matching separator across distinct block elements so
        // the end of one paragraph doesn't accidentally fuse with the next.
        text += '\n';
      }
      prevBlock = block;
      const start = text.length;
      text += textNode.data;
      segments.push({ node: textNode, start, end: text.length });
    }
    current = walker.nextNode();
  }

  if (segments.length === 0) return [];

  const haystack = text.toLowerCase();
  const matches: FindMatch[] = [];
  let segIndex = 0;
  let from = 0;

  while (from <= haystack.length - needleLower.length) {
    const idx = haystack.indexOf(needleLower, from);
    if (idx === -1) break;
    const endIdx = idx + needleLower.length;

    while (segIndex < segments.length && segments[segIndex]!.end <= idx) {
      segIndex += 1;
    }
    const startSeg = segments[segIndex];
    if (!startSeg) break;

    let endSegIndex = segIndex;
    while (endSegIndex < segments.length && segments[endSegIndex]!.end < endIdx) {
      endSegIndex += 1;
    }
    const endSeg = segments[endSegIndex];
    if (endSeg && startSeg.start <= idx && endSeg.start < endIdx) {
      try {
        const range = document.createRange();
        range.setStart(startSeg.node, idx - startSeg.start);
        range.setEnd(endSeg.node, endIdx - endSeg.start);
        matches.push({ turn, range });
      } catch {
        // Ignore stale or invalid DOM offsets if a node changed mid-scan.
      }
    }

    from = idx + needleLower.length;
  }

  return matches;
}

/** Find every case-insensitive occurrence of `query` inside `[data-turn]` elements of `container`. */
export function findThreadMatches(container: HTMLElement | null, query: string): FindMatch[] {
  if (!container) return [];
  const needle = query.trim();
  if (!needle) return [];
  const needleLower = needle.toLowerCase();
  const turns = container.querySelectorAll<HTMLElement>('[data-turn]');
  const matches: FindMatch[] = [];
  turns.forEach((turn) => {
    matches.push(...collectTurnMatches(turn, needleLower));
  });
  return matches;
}

type HighlightConstructor = new (...ranges: AbstractRange[]) => Highlight;

function highlightApi(): { registry: HighlightRegistry; HighlightCtor: HighlightConstructor } | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return null;
  const HighlightCtor = (globalThis as unknown as { Highlight?: HighlightConstructor }).Highlight;
  if (typeof HighlightCtor !== 'function') return null;
  return { registry: CSS.highlights, HighlightCtor };
}

/** Clear all work-thread search highlights from `CSS.highlights`. */
export function clearThreadHighlights(): void {
  const api = highlightApi();
  if (!api) return;
  api.registry.delete(FIND_HIGHLIGHT_ALL);
  api.registry.delete(FIND_HIGHLIGHT_CURRENT);
}

/** Paint all matched ranges and emphasize the currently focused occurrence. */
export function applyThreadHighlights(matches: readonly FindMatch[], activeIndex: number): void {
  const api = highlightApi();
  if (!api) return;

  if (matches.length === 0) {
    api.registry.delete(FIND_HIGHLIGHT_ALL);
    api.registry.delete(FIND_HIGHLIGHT_CURRENT);
    return;
  }

  const allRanges: Range[] = [];
  let activeRange: Range | undefined;

  matches.forEach((match, index) => {
    if (index === activeIndex) {
      activeRange = match.range;
    } else {
      allRanges.push(match.range);
    }
  });

  if (allRanges.length > 0) {
    api.registry.set(FIND_HIGHLIGHT_ALL, new api.HighlightCtor(...allRanges));
  } else {
    api.registry.delete(FIND_HIGHLIGHT_ALL);
  }

  if (activeRange) {
    api.registry.set(FIND_HIGHLIGHT_CURRENT, new api.HighlightCtor(activeRange));
  } else {
    api.registry.delete(FIND_HIGHLIGHT_CURRENT);
  }
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let cur = el;
  while (cur) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/** Scroll the active match range cleanly into the center of its scroll viewport. */
export function scrollMatchIntoView(match: FindMatch | undefined): void {
  if (!match) return;
  const startEl =
    match.range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (match.range.startContainer as HTMLElement)
      : match.range.startContainer.parentElement;

  const rect = typeof match.range.getBoundingClientRect === 'function' ? match.range.getBoundingClientRect() : null;
  const scroller = findScrollContainer(startEl ?? match.turn);

  if (scroller && rect && (rect.width > 0 || rect.height > 0)) {
    const scrollerRect = scroller.getBoundingClientRect();
    const offsetWithinScroller = rect.top - scrollerRect.top;
    const targetTop = scroller.scrollTop + offsetWithinScroller - scroller.clientHeight / 2 + rect.height / 2;
    scroller.scrollTop = Math.max(0, targetTop);
    return;
  }

  const target = startEl ?? match.turn;
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: 'center' });
  }
}
