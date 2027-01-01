import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown';
import type { Code, State, Tokenizer } from 'micromark-util-types';
import type {} from 'remark-parse';
import type { Plugin } from 'unified';

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    latexMath: 'latexMath';
    latexMathData: 'latexMathData';
    latexMathLineEnding: 'latexMathLineEnding';
    dollarMath: 'dollarMath';
    dollarMathData: 'dollarMathData';
  }
}

const BACKSLASH = 92;
const DOLLAR = 36;
const SPACE = 32;
const TAB = 9;
const DIGIT_0 = 48;
const DIGIT_9 = 57;
const OPEN_PAREN = 40;
const CLOSE_PAREN = 41;
const OPEN_BRACKET = 91;
const CLOSE_BRACKET = 93;
// Micromark represents line endings as individual negative codes.
const CARRIAGE_RETURN = -5;
const LINE_FEED = -4;
const CARRIAGE_RETURN_LINE_FEED = -3;

function isSpaceOrTab(code: Code): boolean {
  return code === SPACE || code === TAB;
}

function isLineEnding(code: Code): boolean {
  return code === LINE_FEED || code === CARRIAGE_RETURN || code === CARRIAGE_RETURN_LINE_FEED;
}

function isDigit(code: Code): boolean {
  return code !== null && code >= DIGIT_0 && code <= DIGIT_9;
}

/**
 * Currency-safe single-dollar inline math (`$x^2$`) following Pandoc's
 * `tex_math_dollars` rules:
 * - Opening `$` cannot be followed by whitespace, line ending, or `$` (`$$` is
 *   left to `remark-math`).
 * - Single-dollar math cannot span multiple lines.
 * - Closing `$` cannot be preceded by whitespace and cannot be followed by a
 *   digit or `$`, so currency amounts like `$200.00 ... $77.35` stay plain text.
 * - An unescaped `$` that fails the closing rule aborts the candidate span so
 *   a later `$x^2$` on the same line still parses as math.
 */
const tokenizeDollarMath: Tokenizer = (effects, ok, nok) => {
  let prevCode: Code = null;
  return start;

  function start(code: Code): State | undefined {
    effects.enter('dollarMath');
    effects.enter('dollarMathData');
    effects.consume(code);
    return afterOpen;
  }

  function afterOpen(code: Code): State | undefined {
    if (code === null || code === DOLLAR || isSpaceOrTab(code) || isLineEnding(code)) {
      return nok(code);
    }
    prevCode = code;
    effects.consume(code);
    return code === BACKSLASH ? escaped : body;
  }

  function escaped(code: Code): State | undefined {
    if (code === null || isLineEnding(code)) return nok(code);
    prevCode = code;
    effects.consume(code);
    return body;
  }

  function body(code: Code): State | undefined {
    if (code === null || isLineEnding(code)) return nok(code);
    if (code === DOLLAR) {
      if (isSpaceOrTab(prevCode)) return nok(code);
      effects.consume(code);
      effects.exit('dollarMathData');
      effects.exit('dollarMath');
      return afterClose;
    }
    prevCode = code;
    effects.consume(code);
    return code === BACKSLASH ? escaped : body;
  }

  function afterClose(code: Code): State | undefined {
    if (code === DOLLAR || isDigit(code)) return nok(code);
    return ok(code);
  }
};

// Let Markdown tokenize these before it interprets the delimiters as escapes.
// Text constructs run in prose, including lists, and leave code spans and fences alone.
const tokenizeLatexMath: Tokenizer = (effects, ok, nok) => {
  let closing: Code;
  let dataOpen = true;
  return start;

  function start(code: Code): State | undefined {
    effects.enter('latexMath');
    effects.enter('latexMathData');
    effects.consume(code);
    return open;
  }

  function open(code: Code): State | undefined {
    if (code !== OPEN_PAREN && code !== OPEN_BRACKET) return nok(code);
    closing = code === OPEN_PAREN ? CLOSE_PAREN : CLOSE_BRACKET;
    effects.consume(code);
    return body;
  }

  function body(code: Code): State | undefined {
    if (code === null) return nok(code);
    if (code === LINE_FEED || code === CARRIAGE_RETURN || code === CARRIAGE_RETURN_LINE_FEED) {
      // A separate event lets micromark stitch the paragraph's lines together.
      if (dataOpen) effects.exit('latexMathData');
      dataOpen = false;
      effects.enter('latexMathLineEnding');
      effects.consume(code);
      effects.exit('latexMathLineEnding');
      return body;
    }
    if (!dataOpen) effects.enter('latexMathData');
    dataOpen = true;
    effects.consume(code);
    return code === BACKSLASH ? afterBackslash : body;
  }

  function afterBackslash(code: Code): State | undefined {
    if (code === closing) {
      effects.consume(code);
      effects.exit('latexMathData');
      effects.exit('latexMath');
      return ok;
    }
    // Salvage the next equation when an earlier opening delimiter is unmatched.
    if (code === OPEN_PAREN || code === OPEN_BRACKET) return nok(code);
    if (code !== BACKSLASH) return body(code);
    effects.consume(code);
    return body;
  }
};

const fromMarkdown: FromMarkdownExtension = {
  enter: {
    latexMath(token) {
      const source = this.sliceSerialize(token);
      const value = source.slice(2, -2).trim();
      this.enter({
        type: 'inlineMath',
        value,
        data: {
          hName: 'code',
          hProperties: { className: [source[1] === '[' ? 'math-display' : 'math-inline'] },
          hChildren: [{ type: 'text', value }],
        },
      }, token);
    },
    dollarMath(token) {
      const source = this.sliceSerialize(token);
      const value = source.slice(1, -1);
      this.enter({
        type: 'inlineMath',
        value,
        data: {
          hName: 'code',
          hProperties: { className: ['math-inline'] },
          hChildren: [{ type: 'text', value }],
        },
      }, token);
    },
  },
  exit: {
    latexMath(token) {
      this.exit(token);
    },
    dollarMath(token) {
      this.exit(token);
    },
  },
};

export const remarkLatexDelimiters: Plugin = function () {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    text: {
      [BACKSLASH]: { tokenize: tokenizeLatexMath },
      [DOLLAR]: {
        tokenize: tokenizeDollarMath,
        previous: (code) => code !== DOLLAR,
      },
    },
  });
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
};
