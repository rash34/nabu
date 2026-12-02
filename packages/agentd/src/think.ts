// Separates a model's "thinking" from its answer in a text stream.
// Handles <think>…</think> blocks, reasoning that leaks without an opening tag
// (everything before a lone </think> is reclassified as reasoning), and tags split across chunks.

const OPEN = '<think>';
const CLOSE = '</think>';

export interface SplitDelta {
  answer: string;
  reasoning: string;
  /** True when text already shown as answer was moved to reasoning (a lone </think> arrived). */
  reclassified: boolean;
}

/** Typical openings of leaked (untagged) reasoning from small local models. */
const LEAK_START = /^\s*(okay|ok,|alright|hmm|let me|let's|so,? the user|the user|first,|wait|i need to|i should|we need to)\b/i;
const SNIFF_CHARS = 24;

export class ThinkSplitter {
  answer = '';
  reasoning = '';
  private inThink = false;
  private carry = '';
  private sniffing: boolean;
  private implicit = false;

  /** guessLeak: treat an answer that opens like reasoning as reasoning until </think> arrives. */
  constructor(opts: { guessLeak?: boolean } = {}) {
    this.sniffing = !!opts.guessLeak;
  }

  push(chunk: string): SplitDelta {
    let text = this.carry + chunk;
    this.carry = '';
    const out: SplitDelta = { answer: '', reasoning: '', reclassified: false };

    if (this.sniffing) {
      const trimmed = text.trimStart();
      if (trimmed.startsWith('<')) {
        this.sniffing = false; // explicit tags will be handled below
      } else if (LEAK_START.test(trimmed)) {
        this.sniffing = false;
        this.inThink = true;
        this.implicit = true;
      } else if (trimmed.length < SNIFF_CHARS) {
        this.carry = text; // not enough text to decide yet
        return out;
      } else {
        this.sniffing = false;
      }
    }

    while (text.length) {
      const tag = this.inThink ? CLOSE : OPEN;
      const otherClose = !this.inThink ? text.indexOf(CLOSE) : -1;
      const idx = text.indexOf(tag);

      // A closing tag without an opening one: what came before was reasoning.
      if (!this.inThink && otherClose >= 0 && (idx < 0 || otherClose < idx)) {
        const before = text.slice(0, otherClose);
        this.reasoning += this.answer + before;
        this.answer = '';
        out.answer = '';
        out.reasoning = '';
        out.reclassified = true;
        text = text.slice(otherClose + CLOSE.length).replace(/^\s+/, '');
        continue;
      }
      if (idx >= 0) {
        this.emit(out, text.slice(0, idx));
        this.inThink = !this.inThink;
        text = text.slice(idx + tag.length);
        if (!this.inThink) text = text.replace(/^\s+/, '');
        continue;
      }
      // Keep a possible partial tag at the end for the next chunk.
      const keep = partialSuffix(text, this.inThink ? [CLOSE] : [OPEN, CLOSE]);
      this.emit(out, text.slice(0, text.length - keep));
      this.carry = text.slice(text.length - keep);
      break;
    }
    return out;
  }

  /** Flush any held-back partial tag at the end of the stream. */
  end(): SplitDelta {
    const out: SplitDelta = { answer: '', reasoning: '', reclassified: false };
    this.sniffing = false;
    this.emit(out, this.carry);
    this.carry = '';
    // A guessed thought that never closed was the whole reply: show it as the answer rather than lose it.
    if (this.implicit && this.inThink && !this.answer) {
      this.answer = this.reasoning;
      this.reasoning = '';
      out.reclassified = true;
    }
    return out;
  }

  private emit(out: SplitDelta, s: string): void {
    if (!s) return;
    if (this.inThink) {
      this.reasoning += s;
      out.reasoning += s;
    } else {
      this.answer += s;
      out.answer += s;
    }
  }
}

function partialSuffix(text: string, tags: string[]): number {
  let best = 0;
  for (const tag of tags) {
    for (let n = Math.min(tag.length - 1, text.length); n > best; n--) {
      if (text.endsWith(tag.slice(0, n))) {
        best = n;
        break;
      }
    }
  }
  return best;
}

/** One-shot split for complete texts (task step text). */
export function splitThink(text: string): { answer: string; reasoning: string } {
  const s = new ThinkSplitter();
  s.push(text);
  s.end();
  return { answer: s.answer.trim(), reasoning: s.reasoning.trim() };
}
