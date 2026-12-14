import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown';
import type { Code, State, Tokenizer } from 'micromark-util-types';
import type {} from 'remark-parse';
import type { Plugin } from 'unified';

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    latexMath: 'latexMath';
    latexMathData: 'latexMathData';
    latexMathLineEnding: 'latexMathLineEnding';
  }
}

const BACKSLASH = 92;
const OPEN_PAREN = 40;
const CLOSE_PAREN = 41;
const OPEN_BRACKET = 91;
const CLOSE_BRACKET = 93;
// Micromark represents line endings as individual negative codes.
const CARRIAGE_RETURN = -5;
const LINE_FEED = -4;
const CARRIAGE_RETURN_LINE_FEED = -3;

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
  },
  exit: {
    latexMath(token) {
      this.exit(token);
    },
  },
};

export const remarkLatexDelimiters: Plugin = function () {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ text: { [BACKSLASH]: { tokenize: tokenizeLatexMath } } });
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
};
