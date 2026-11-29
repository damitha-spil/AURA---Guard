/**
 * Code metrics for a set of source files: cyclomatic complexity, long
 * functions and duplicated code.
 *
 * Pure: no filesystem, git, network or model. Figures are approximate. A small
 * lexer blanks comments, strings, regex, char literals and JSX text (keeping
 * line numbers). A token pass then matches brackets and finds function bodies
 * from the tokens before each opening brace. This is not a compiler, so
 * unusual syntax can shift the counts. Files whose brackets do not balance are
 * reported as partial.
 */

export interface SourceFile {
  path: string;
  text: string;
}

export interface FunctionMetric {
  file: string;
  name: string;
  line: number;
  endLine: number;
  lines: number;
  cyclomatic: number;
  maxNesting: number;
}

export interface DuplicateBlock {
  hash: string;
  lines: number;
  places: { file: string; line: number; endLine: number }[];
}

const UNCAPPED = new WeakMap<object, { functions: FunctionMetric[]; duplicates: DuplicateBlock[] }>();

export interface CodeMetrics {
  status: "measured" | "partial" | "not_measured";
  filesMeasured: number;
  filesUnsupported: number;
  codeLines: number;
  functions: FunctionMetric[];
  functionCount: number;
  complexOver: number;
  longOver: number;
  duplicatedLines: number;
  duplicatedPct: number | null;
  duplicates: DuplicateBlock[];
  notes: string[];
}

// Limits. Each one is a named constant. Reaching an analysis limit makes the
// result "partial", because some work was dropped.

/** Files analysed per call. Bounds time and memory on a PC that runs out easily. */
const MAX_FILES = 2000;
/** Largest single file analysed. Generated bundles are huge and are not what a quality review judges. */
const MAX_FILE_CHARS = 512 * 1024;
/** Total characters analysed per call. Keeps one call inside the engine's time budget. */
const MAX_TOTAL_CHARS = 8 * 1024 * 1024;
/** Code lines kept for the duplicate search. Window keys are built per line, so this bounds memory. */
const MAX_DUPLICATE_LINES = 200000;
/** Longest escaped char literal scanned, such as '\u{10FFFF}'. Anything longer is not treated as a char literal. */
const MAX_CHAR_LITERAL_SCAN = 12;
/**
 * Tokens looked at backwards from an opening brace to find its header. Bounds the
 * work per brace, so a long line of braces stays linear. Real headers (generics,
 * return types, where clauses) are far shorter than this.
 */
const MAX_HEADER_TOKENS = 200;
/** Functions in the returned list. The counts always cover every function. */
const MAX_FUNCTIONS_REPORTED = 50;
/** Duplicate blocks in the returned list. The count covers every block. */
const MAX_DUPLICATE_BLOCKS_REPORTED = 20;
/** Cyclomatic complexity above this is counted as "over". A common review threshold. */
const CYCLOMATIC_LIMIT = 15;
/** Functions longer than this many lines are counted as "long". */
const LONG_FUNCTION_LINES = 80;
/** Shortest run of normalised code lines reported as duplicated. */
const MIN_DUPLICATE_LINES = 10;

const NOTE_APPROXIMATE =
  "Figures are approximate: a small lexer and token scanner, not a compiler. Unusual syntax can shift the counts.";
const NOTE_COMPLEXITY =
  "Cyclomatic = 1 + if, for, foreach, while, case, catch, ternary ?:, &&, || and ??. Rust counts match arms (=>) and does not count ?. else, default, ?. and optional ?: are not counted.";
const NOTE_FUNCTIONS =
  "Functions are found from the tokens before each brace block. Arrow functions without braces, class fields and C# switch expressions are not counted as functions.";
const NOTE_DUPLICATES =
  "Duplication: exact match on code lines with whitespace collapsed, in windows of at least 10 lines. Imports and using lines are ignored. Comments are ignored; string and JSX text is compared.";
const NOTE_SCOPE =
  "Only the files passed in are measured. Test and generated files are included only when they are passed in.";
const NOTE_JSX =
  "JSX: text between tags is not code and is skipped. Expressions inside braces are counted. A generic arrow with no comma in a .tsx file can be read as JSX.";

type Lang = "js" | "cs" | "rs";

interface Stripped {
  /** Same length and line breaks as the input. Comments, strings, regex, char literals and JSX text are blanked. */
  code: string;
  /** Start and end offsets of every comment, flattened: from, to, from, to, ... */
  comments: number[];
  /** False when the lexer ends inside a template, JSX element or brace it opened. */
  balanced: boolean;
}

interface Stream {
  lang: Lang;
  tt: string[];
  tp: number[];
  match: number[];
}

interface RawFunction {
  name: string;
  line: number;
  endLine: number;
  cyclomatic: number;
  maxNesting: number;
  ctrlBase: number;
}

type BraceInfo = { kind: "block" } | { kind: "ctrl" } | { kind: "fn"; nameIdx: number; name: string };

const BLOCK: BraceInfo = { kind: "block" };
const CTRL: BraceInfo = { kind: "ctrl" };

/** Word directly before "{" that makes the block a control block (else {, try {, ...). */
const CTRL_AFTER: Record<Lang, ReadonlySet<string>> = {
  js: new Set(["else", "try", "finally", "do"]),
  cs: new Set(["else", "try", "finally", "do", "checked", "unchecked"]),
  rs: new Set(["else", "loop", "unsafe"]),
};

/** A control keyword reached while walking back from a "{" makes it a control block. */
const CTRL_WALK: Record<Lang, ReadonlySet<string>> = {
  js: new Set(["if", "else", "for", "while", "do", "switch", "try", "catch", "finally", "with"]),
  cs: new Set(["if", "else", "for", "foreach", "while", "do", "switch", "try", "catch", "finally", "using", "lock", "fixed", "checked", "unchecked"]),
  rs: new Set(["if", "else", "for", "while", "loop", "match", "unsafe"]),
};

/** A word before "(" that makes the parenthesised group a control header: if (...) {. */
const CTRL_CALL: Record<Lang, ReadonlySet<string>> = {
  js: new Set(["if", "for", "while", "switch", "catch", "with"]),
  cs: new Set(["if", "for", "foreach", "while", "switch", "catch", "using", "lock", "fixed", "checked", "unchecked"]),
  rs: new Set(["if", "while", "for", "match"]),
};

/** Keywords that may stand before a control header in the same statement (if let ... = f(x) {). */
const CTRL_IN_STATEMENT: Record<Lang, ReadonlySet<string>> = {
  js: new Set(["if", "while", "for", "switch"]),
  cs: new Set(["if", "while", "for", "foreach", "switch", "using", "lock"]),
  rs: new Set(["if", "while", "for", "match"]),
};

/** Words that look like calls in a header but are not function names. */
const NOT_A_FUNCTION_NAME = new Set([
  "return", "new", "typeof", "await", "yield", "throw", "delete", "void", "in", "of",
  "super", "sizeof", "nameof", "else", "do", "try", "finally", "case", "default",
]);

/** A "?" followed by one of these is a nullable marker, not the start of a ternary. */
const NOT_TERNARY_AFTER_QUESTION = new Set([">", ",", ")", ";", "]", "=", "}", "?"]);

/** Words that count as a decision point, per language. */
const DECISION_WORDS: Record<Lang, ReadonlySet<string>> = {
  js: new Set(["if", "for", "while", "case", "catch"]),
  cs: new Set(["if", "for", "foreach", "while", "case", "catch"]),
  rs: new Set(["if", "for", "while"]),
};


/** Two-character and three-character operators the token pass needs to see as one token. */
const MULTI_OPS = ["??=", "===", "!==", "=>", "->", "::", "?.", "??", "&&", "||", "==", "!=", "<=", ">=", "+=", "-=", "*=", "&=", "|=", "%=", "^="];

/** After these tokens a slash starts a regex literal, not a division. */
const REGEX_PREFIX_PUNCT = "(,=:[!&|?{};+-*%<>~^";
const REGEX_PREFIX_WORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw",
  "case", "do", "else", "yield", "await",
]);

function langOf(path: string): Lang | null {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = path.slice(dot + 1).toLowerCase();
  switch (ext) {
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "js";
    case "cs":
      return "cs";
    case "rs":
      return "rs";
    default:
      return null;
  }
}

/** JSX is read in JavaScript files and in .tsx/.jsx. Plain .ts/.mts/.cts files use <T> for generics. */
function jsxEnabled(path: string): boolean {
  return !/\.(ts|mts|cts)$/i.test(path);
}

function isIdentCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code >= 128
  );
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isSpace(c: string): boolean {
  return c.length === 1 && c.trim() === "";
}

/** A name token: starts with a letter, _, $ or non-ASCII, not a digit. */
function isName(t: string): boolean {
  return t.length > 0 && isIdentCode(t.charCodeAt(0)) && !isDigitCode(t.charCodeAt(0));
}

function at(tt: string[], idx: number): string {
  return idx >= 0 ? (tt[idx] ?? "") : "";
}

/**
 * Copies text but replaces ranges with spaces. Newlines are kept, so every
 * character keeps its line number. Ranges must be added in increasing order.
 * Comment ranges are also recorded so a comment-free copy can be built later.
 */
class Masker {
  private readonly text: string;
  private readonly parts: string[] = [];
  private readonly commentRanges: number[] = [];
  private copied = 0;

  constructor(text: string) {
    this.text = text;
  }

  blank(from: number, to: number, comment = false): void {
    if (to <= from) return;
    if (from > this.copied) this.parts.push(this.text.slice(this.copied, from));
    this.parts.push(this.text.slice(from, to).replace(/[^\n]/g, " "));
    this.copied = to;
    if (comment) this.commentRanges.push(from, to);
  }

  finish(): Stripped {
    if (this.copied < this.text.length) this.parts.push(this.text.slice(this.copied));
    return { code: this.parts.join(""), comments: this.commentRanges, balanced: true };
  }
}

/** Returns text with the given ranges blanked (line breaks kept). Ranges are flat pairs. */
function blankRanges(text: string, ranges: number[]): string {
  const parts: string[] = [];
  let copied = 0;
  for (let r = 0; r < ranges.length; r += 2) {
    const from = ranges[r] ?? 0;
    const to = ranges[r + 1] ?? from;
    if (from > copied) parts.push(text.slice(copied, from));
    parts.push(text.slice(from, to).replace(/[^\n]/g, " "));
    copied = to;
  }
  if (copied < text.length) parts.push(text.slice(copied));
  return parts.join("");
}

function nextNewline(text: string, from: number): number {
  const k = text.indexOf("\n", from);
  return k < 0 ? text.length : k;
}

/** Scans a quoted string that starts at `start`. Returns the index just after it. */
function scanQuoted(text: string, start: number, stopAtNewline: boolean): number {
  const quote = text.charAt(start);
  const n = text.length;
  let j = start + 1;
  while (j < n) {
    const ch = text.charAt(j);
    if (ch === "\\") {
      j += 2;
      continue;
    }
    if (ch === quote) return j + 1;
    if (ch === "\n" && stopAtNewline) return j;
    j++;
  }
  return n;
}

/** C# verbatim string @"...": no backslash escapes, "" is a quote, may span lines. */
function scanVerbatim(text: string, start: number): number {
  const n = text.length;
  let j = start + 1;
  while (j < n) {
    if (text.charAt(j) === '"') {
      if (text.charAt(j + 1) === '"') {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j++;
  }
  return n;
}

/** C# raw string """...""": closed by a run of the same number of quotes. */
function scanRawCs(text: string, start: number): number {
  let q = start;
  while (text.charAt(q) === '"') q++;
  const count = q - start;
  const close = '"'.repeat(count);
  const e = text.indexOf(close, q);
  return e < 0 ? text.length : e + count;
}

/** Escaped char literal starting at `i` (text[i] is the opening quote). Returns end or -1. */
function scanCharEscape(text: string, i: number): number {
  const limit = Math.min(text.length, i + 3 + MAX_CHAR_LITERAL_SCAN);
  for (let k = i + 3; k < limit; k++) {
    const ch = text.charAt(k);
    if (ch === "'") return k + 1;
    if (ch === "\n") return -1;
  }
  return -1;
}

/** C# char literal. Returns end index, or -1 when this quote is not a char literal. */
function scanCsChar(text: string, i: number): number {
  if (text.charAt(i + 1) === "\\") return scanCharEscape(text, i);
  const d = text.charAt(i + 1);
  if (d === "" || d === "\n" || d === "'") return -1;
  return text.charAt(i + 2) === "'" ? i + 3 : -1;
}

/**
 * Rust char literal. Returns end index, or -1 for a lifetime such as 'a or 'static,
 * which is code and must not be blanked.
 */
function scanRsChar(text: string, i: number): number {
  if (text.charAt(i + 1) === "\\") return scanCharEscape(text, i);
  const d = text.charAt(i + 1);
  if (d === "" || d === "\n" || d === "'") return -1;
  const code = d.charCodeAt(0);
  const width = code >= 0xd800 && code <= 0xdbff ? 2 : 1;
  return text.charAt(i + 1 + width) === "'" ? i + 2 + width : -1;
}

function regexAllowed(tok: string): boolean {
  if (tok === "") return true;
  if (tok.length === 1) return REGEX_PREFIX_PUNCT.includes(tok);
  return REGEX_PREFIX_WORDS.has(tok);
}

/** Scans a JS regex literal at `start`. Returns its end, or -1 if it is not terminated on this line. */
function scanRegex(text: string, start: number): number {
  const n = text.length;
  let j = start + 1;
  let inClass = false;
  while (j < n) {
    const ch = text.charAt(j);
    if (ch === "\n") return -1;
    if (ch === "\\") {
      j += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
    } else if (ch === "[") {
      inClass = true;
    } else if (ch === "/") {
      j++;
      while (j < n && isIdentCode(text.charCodeAt(j))) j++;
      return j;
    }
    j++;
  }
  return -1;
}

/** True when `<name,` or `<name extends` starts a generic, not a JSX element. */
function isGenericLookahead(text: string, j: number): boolean {
  let k = j;
  while (k < text.length && isIdentCode(text.charCodeAt(k))) k++;
  while (k < text.length && isSpace(text.charAt(k))) k++;
  return text.charAt(k) === "," || text.startsWith("extends", k);
}

interface JsxCtx {
  kind: "tmpl" | "jsxExpr" | "jsxChildren" | "jsxTag";
  at: number;
}

function stripJs(text: string, jsx: boolean): Stripped {
  const out = new Masker(text);
  const n = text.length;
  const ctx: JsxCtx[] = [];
  let depth = 0;
  let lastTok = "";
  const top = (): JsxCtx | undefined => ctx[ctx.length - 1];

  // Template text from j. tStart is where the blanked region begins. Returns where code resumes.
  const templateText = (j: number, tStart: number): number => {
    let k = j;
    while (k < n) {
      const ch = text.charAt(k);
      if (ch === "\\") {
        k += 2;
        continue;
      }
      if (ch === "`") {
        out.blank(tStart, k + 1);
        return k + 1;
      }
      if (ch === "$" && text.charAt(k + 1) === "{") {
        out.blank(tStart, k + 2);
        ctx.push({ kind: "tmpl", at: depth });
        return k + 2;
      }
      k++;
    }
    out.blank(tStart, n);
    return n;
  };

  let i = 0;
  while (i < n) {
    const cur = top();
    const c = text.charAt(i);
    const d = text.charAt(i + 1);

    // JSX children: text is not code. "{" opens an expression; "<" opens a tag or closes one.
    if (cur && cur.kind === "jsxChildren") {
      let j = i;
      while (j < n && text.charAt(j) !== "<" && text.charAt(j) !== "{") j++;
      out.blank(i, j);
      i = j;
      if (i >= n) break;
      if (text.charAt(i) === "{") {
        depth++;
        ctx.push({ kind: "jsxExpr", at: depth });
        i++;
        lastTok = "{";
        continue;
      }
      const nx = text.charAt(i + 1);
      if (nx === "/") {
        ctx.pop();
        const e = text.indexOf(">", i);
        const end = e < 0 ? n : e + 1;
        out.blank(i, end);
        i = end;
        lastTok = ">";
        continue;
      }
      if (nx === ">") {
        ctx.push({ kind: "jsxChildren", at: depth });
        i += 2;
        lastTok = ">";
        continue;
      }
      if (isIdentCode(text.charCodeAt(i + 1)) && !isDigitCode(text.charCodeAt(i + 1))) {
        ctx.push({ kind: "jsxTag", at: depth });
        i++;
        lastTok = "<";
        continue;
      }
      out.blank(i, i + 1);
      i++;
      continue;
    }

    // Inside an opening tag: attribute strings are text; "{" starts an expression; ">" ends the tag.
    if (cur && cur.kind === "jsxTag") {
      if (c === '"' || c === "'") {
        const end = scanQuoted(text, i, false);
        out.blank(i, end);
        i = end;
        continue;
      }
      if (c === "{") {
        depth++;
        ctx.push({ kind: "jsxExpr", at: depth });
        i++;
        lastTok = "{";
        continue;
      }
      if (c === "/" && d === ">") {
        ctx.pop();
        i += 2;
        lastTok = ">";
        continue;
      }
      if (c === ">") {
        ctx.pop();
        ctx.push({ kind: "jsxChildren", at: depth });
        i++;
        lastTok = ">";
        continue;
      }
    }

    if (c === "/" && d === "/") {
      const e = nextNewline(text, i);
      out.blank(i, e, true);
      i = e;
      continue;
    }
    if (c === "/" && d === "*") {
      const e = text.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      out.blank(i, end, true);
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = scanQuoted(text, i, true);
      out.blank(i, end);
      i = end;
      lastTok = "lit";
      continue;
    }
    if (c === "`") {
      i = templateText(i + 1, i);
      lastTok = "lit";
      continue;
    }
    if (c === "/" && regexAllowed(lastTok)) {
      const end = scanRegex(text, i);
      if (end > 0) {
        out.blank(i, end);
        i = end;
        lastTok = "lit";
        continue;
      }
    }
    if (jsx && c === "<" && regexAllowed(lastTok)) {
      if (d === ">") {
        ctx.push({ kind: "jsxChildren", at: depth });
        i += 2;
        lastTok = ">";
        continue;
      }
      if (isIdentCode(d.charCodeAt(0)) && !isDigitCode(d.charCodeAt(0)) && !isGenericLookahead(text, i + 1)) {
        ctx.push({ kind: "jsxTag", at: depth });
        i++;
        lastTok = "<";
        continue;
      }
    }
    if (c === "}") {
      const t2 = top();
      if (t2 && (t2.kind === "tmpl" || t2.kind === "jsxExpr") && t2.at === depth) {
        ctx.pop();
        if (t2.kind === "jsxExpr") {
          depth--;
          i++;
          lastTok = "}";
          continue;
        }
        i = templateText(i + 1, i);
        lastTok = "lit";
        continue;
      }
      if (depth > 0) depth--;
    } else if (c === "{") {
      depth++;
    }
    if (isIdentCode(text.charCodeAt(i))) {
      let j = i + 1;
      while (j < n && isIdentCode(text.charCodeAt(j))) j++;
      lastTok = text.slice(i, j);
      i = j;
      continue;
    }
    if (!isSpace(c)) lastTok = c;
    i++;
  }
  const result = out.finish();
  result.balanced = ctx.length === 0 && depth === 0;
  return result;
}

function stripCs(text: string): Stripped {
  const out = new Masker(text);
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charAt(i);
    const d = text.charAt(i + 1);
    if (c === "/" && d === "/") {
      const e = nextNewline(text, i);
      out.blank(i, e, true);
      i = e;
      continue;
    }
    if (c === "/" && d === "*") {
      const e = text.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      out.blank(i, end, true);
      i = end;
      continue;
    }
    if (c === "@" || c === "$" || c === '"') {
      // Prefixes: @ (verbatim), $ (interpolated), or both in either order.
      let p = i;
      let verbatim = false;
      while (p < n && p - i < 3 && (text.charAt(p) === "@" || text.charAt(p) === "$")) {
        if (text.charAt(p) === "@") verbatim = true;
        p++;
      }
      if (text.charAt(p) === '"') {
        let end: number;
        if (text.startsWith('"""', p)) end = scanRawCs(text, p);
        else if (verbatim) end = scanVerbatim(text, p);
        else end = scanQuoted(text, p, true);
        out.blank(i, end);
        i = end;
        continue;
      }
    }
    if (c === "'") {
      const end = scanCsChar(text, i);
      if (end > 0) {
        out.blank(i, end);
        i = end;
        continue;
      }
    }
    i++;
  }
  return out.finish();
}

function stripRs(text: string): Stripped {
  const out = new Masker(text);
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charAt(i);
    const d = text.charAt(i + 1);
    if (c === "/" && d === "/") {
      const e = nextNewline(text, i);
      out.blank(i, e, true);
      i = e;
      continue;
    }
    if (c === "/" && d === "*") {
      // Rust block comments nest.
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        const a = text.charAt(j);
        const b = text.charAt(j + 1);
        if (a === "/" && b === "*") {
          depth++;
          j += 2;
        } else if (a === "*" && b === "/") {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      const end = Math.min(j, n);
      out.blank(i, end, true);
      i = end;
      continue;
    }
    if (c === '"') {
      const end = scanQuoted(text, i, false);
      out.blank(i, end);
      i = end;
      continue;
    }
    if (c === "'") {
      const end = scanRsChar(text, i);
      if (end > 0) {
        out.blank(i, end);
        i = end;
      } else {
        i++;
      }
      continue;
    }
    if (isIdentCode(text.charCodeAt(i))) {
      let j = i + 1;
      while (j < n && isIdentCode(text.charCodeAt(j))) j++;
      const word = text.slice(i, j);
      if (word === "r" || word === "br") {
        // Raw string: r"..." or r#"..."#, closed by a quote and the same number of hashes.
        let h = j;
        while (text.charAt(h) === "#") h++;
        if (text.charAt(h) === '"') {
          const close = '"' + "#".repeat(h - j);
          const e = text.indexOf(close, h + 1);
          const end = e < 0 ? n : e + close.length;
          out.blank(i, end);
          i = end;
          continue;
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return out.finish();
}

function stripText(text: string, lang: Lang, path: string): Stripped {
  if (lang === "js") return stripJs(text, jsxEnabled(path));
  if (lang === "cs") return stripCs(text);
  return stripRs(text);
}

/** Splits code into tokens: names (letters, digits, _, $), multi-character operators, and single characters. */
function tokenize(code: string): { tt: string[]; tp: number[] } {
  const tt: string[] = [];
  const tp: number[] = [];
  const n = code.length;
  let i = 0;
  while (i < n) {
    const c = code.charAt(i);
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (isIdentCode(code.charCodeAt(i))) {
      let j = i + 1;
      while (j < n && isIdentCode(code.charCodeAt(j))) j++;
      tt.push(code.slice(i, j));
      tp.push(i);
      i = j;
      continue;
    }
    let op = "";
    for (const candidate of MULTI_OPS) {
      if (code.startsWith(candidate, i)) {
        op = candidate;
        break;
      }
    }
    const tok = op === "" ? c : op;
    tt.push(tok);
    tp.push(i);
    i += tok.length;
  }
  return { tt, tp };
}

const CLOSER_OPENER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** Pairs brackets. Returns the partner index for each bracket, and whether all brackets balance. */
function matchBrackets(tt: string[]): { match: number[]; balanced: boolean } {
  const match = new Array<number>(tt.length).fill(-1);
  const stack: number[] = [];
  let balanced = true;
  for (let k = 0; k < tt.length; k++) {
    const t = tt[k] ?? "";
    if (t === "(" || t === "[" || t === "{") {
      stack.push(k);
    } else if (t === ")" || t === "]" || t === "}") {
      const top = stack[stack.length - 1];
      if (top === undefined || at(tt, top) !== CLOSER_OPENER[t]) {
        balanced = false;
        continue;
      }
      stack.pop();
      match[top] = k;
      match[k] = top;
    }
  }
  if (stack.length > 0) balanced = false;
  return { match, balanced };
}

/** The text between a parameter list and its body must be empty or a return type, where clause or throws list. */
function segmentOk(tt: string[], from: number, to: number): boolean {
  if (from >= to) return true;
  const first = tt[from] ?? "";
  return first === ":" || first === "->" || first === "where" || first === "throws";
}

/**
 * Name of a variable or property that an expression is assigned to, given the index
 * of the expression's first token. Handles `x = `, `x: T = ` and `key: `.
 * Returns the name token index, or -1.
 */
function assignedBefore(tt: string[], start: number): number {
  let s = start;
  if (at(tt, s - 1) === "async") s--;
  if (at(tt, s - 1) === "=") {
    if (at(tt, s - 3) === ":" && isName(at(tt, s - 4))) return s - 4;
    if (isName(at(tt, s - 2))) return s - 2;
    return -1;
  }
  if (at(tt, s - 1) === ":" && isName(at(tt, s - 2))) {
    const before = at(tt, s - 3);
    if (before === "{" || before === ",") return s - 2;
  }
  return -1;
}

/** For "(params): Type =>" returns the index of the ")" that closes the parameter list, or -1. */
function arrowReturnTypeClose(st: Stream, arrowIdx: number): number {
  const { tt, match } = st;
  let q = arrowIdx - 1;
  let guard = 0;
  while (q >= 0 && guard < MAX_HEADER_TOKENS) {
    guard++;
    const t = at(tt, q);
    if (t === ")") {
      const o = match[q];
      if (o === undefined || o < 0) return -1;
      return at(tt, q + 1) === ":" ? q : -1;
    }
    if (t === ";" || t === "{" || t === "}" || t === "(" || t === "=" || t === "=>" || t === "[") return -1;
    q--;
  }
  return -1;
}

/** A "{" after ":" is a type literal when the token after its closing brace is a body or a union member. */
function isTypeLiteralBrace(tt: string[], match: number[], k: number): boolean {
  const m = match[k];
  if (m === undefined || m < 0) return false;
  const after = at(tt, m + 1);
  return after === "{" || after === "|" || after === "&" || after === "[";
}

/**
 * Walks back from a "{" to decide whether it opens a function body, a control
 * block, or an ordinary block. Parameter lists are matched by bracket, so
 * destructuring, default values, object types and generics do not end the header.
 */
function classifyBrace(st: Stream, k: number): BraceInfo {
  const { tt, match, lang } = st;
  const prev = at(tt, k - 1);
  if (CTRL_AFTER[lang].has(prev)) return CTRL;
  // Object types, not bodies: Promise<{ a: 1 }>, A | { b: 2 }, and "): { a: string } {" where the
  // real body follows the type's closing brace.
  if (prev === "<") return BLOCK;
  if ((prev === ":" || prev === "|" || prev === "&") && isTypeLiteralBrace(tt, match, k)) return BLOCK;

  if (prev === "=>") {
    if (lang === "rs") return BLOCK;
    let s = k - 2;
    if (at(tt, s) === ")") {
      const o = match[s];
      if (o === undefined || o < 0) return BLOCK;
      s = o;
    } else {
      // An arrow with a return type: ({ a }): number => {. Find the ")" before the ":" type.
      const close = arrowReturnTypeClose(st, k - 1);
      if (close >= 0) {
        const o = match[close];
        if (o === undefined || o < 0) return BLOCK;
        s = o;
      }
    }
    const named = assignedBefore(tt, s);
    if (named >= 0) return { kind: "fn", nameIdx: named, name: at(tt, named) };
    return { kind: "fn", nameIdx: s, name: "(anonymous)" };
  }

  let j = k - 1;
  let steps = 0;
  while (j >= 0 && steps < MAX_HEADER_TOKENS) {
    steps++;
    const t = at(tt, j);
    if (t === ")") {
      const o = match[j];
      if (o === undefined || o < 0) return BLOCK;
      const before = at(tt, o - 1);
      if (!(isName(before) || before === ">")) {
        // A group that is not a parameter list, such as Result<(), E>. Skip it.
        j = o - 1;
        continue;
      }
      if (!segmentOk(tt, j + 1, k)) return BLOCK;
      const res = resolveHeaderName(st, o - 1);
      if (res === "ctrl") return CTRL;
      if (res === null) {
        j = o - 1;
        continue;
      }
      if (statementHasCtrlBefore(st, res.idx)) return CTRL;
      return { kind: "fn", nameIdx: res.idx, name: res.name };
    }
    if (t === "}") {
      // An object type literal in a return type: "): { a: string } {". Any other "}" ends the walk.
      const m = match[j];
      if (m === undefined || m < 0) return BLOCK;
      const before = at(tt, m - 1);
      // After "|" or "&" a "}" is only a type literal when the rule above agrees. A body after a
      // union return type ("qa" | "review") must not be jumped over.
      const unionMember = (before === "|" || before === "&") && isTypeLiteralBrace(tt, match, m);
      if (before !== ":" && before !== "<" && before !== "," && !unionMember) return BLOCK;
      j = m - 1;
      continue;
    }
    if (t === "]") {
      const m = match[j];
      if (m === undefined || m < 0) return BLOCK;
      j = m - 1;
      continue;
    }
    if (t === ";" || t === "{" || t === "(" || t === "[" || t === "=>") return BLOCK;
    if (CTRL_WALK[lang].has(t)) return CTRL;
    j--;
  }
  return BLOCK;
}

/** Name of the function whose parameter list closes at token `n`. "ctrl" for if/for/while/... */
function resolveHeaderName(st: Stream, n: number): { idx: number; name: string } | "ctrl" | null {
  const { tt, match, lang } = st;
  let idx = n;
  let name = at(tt, n);
  if (name === ">") {
    // Generic parameters: find the matching "<" and take the name before it.
    let depth = 0;
    let found = -1;
    let guard = 0;
    for (let q = n; q >= 0 && guard < MAX_HEADER_TOKENS; q--, guard++) {
      const t = at(tt, q);
      if (t === ")" || t === "]" || t === "}") {
        const m = match[q];
        if (m === undefined || m < 0) break;
        q = m;
        continue;
      }
      if (t === ">") depth++;
      else if (t === "<") {
        depth--;
        if (depth === 0) {
          found = q;
          break;
        }
      }
    }
    if (found < 0) return null;
    idx = found - 1;
    name = at(tt, idx);
  }
  if (!isName(name)) return null;
  if (name === "function") {
    const named = assignedBefore(tt, idx);
    if (named >= 0) return { idx: named, name: at(tt, named) };
    return { idx, name: "(anonymous)" };
  }
  if (CTRL_CALL[lang].has(name)) return "ctrl";
  if (NOT_A_FUNCTION_NAME.has(name)) return null;
  if ((name === "base" || name === "this") && at(tt, idx - 1) === ":") return null;
  return { idx, name };
}

/** True when a control keyword (if let ... = f(x) {) comes before token `idx` in the same statement. */
function statementHasCtrlBefore(st: Stream, idx: number): boolean {
  const { tt, match, lang } = st;
  let q = idx - 1;
  let guard = 0;
  while (q >= 0 && guard < MAX_HEADER_TOKENS) {
    guard++;
    const t = at(tt, q);
    if (t === ";" || t === "{" || t === "}" || t === "(" || t === "[") return false;
    if (t === ")" || t === "]") {
      const m = match[q];
      if (m === undefined || m < 0) return false;
      q = m - 1;
      continue;
    }
    if (CTRL_IN_STATEMENT[lang].has(t)) return true;
    q--;
  }
  return false;
}

/** Finds all functions with a brace body, and counts decisions for each. */
function analyzeTokens(st: Stream, lineAt: (offset: number) => number, lastLine: number): RawFunction[] {
  const { tt, tp, lang } = st;
  const fns: RawFunction[] = [];
  const frames: { fn: number; prevFn: number; ctrl: boolean; savedPending: number }[] = [];
  const decisionWords = DECISION_WORDS[lang];
  let currentFn = -1;
  let ctrlDepth = 0;
  let pending = 0;

  const bump = (): void => {
    if (currentFn < 0) return;
    const f = fns[currentFn];
    if (f) f.cyclomatic++;
  };

  const closeFrame = (fr: { fn: number; prevFn: number; ctrl: boolean; savedPending: number }, endLine: number): void => {
    if (fr.fn >= 0) {
      const f = fns[fr.fn];
      if (f) f.endLine = endLine;
    }
    if (fr.ctrl) ctrlDepth--;
    currentFn = fr.prevFn;
  };

  for (let k = 0; k < tt.length; k++) {
    const t = at(tt, k);
    if (t === "{") {
      const info = classifyBrace(st, k);
      const ctrl = info.kind === "ctrl";
      // A "?" waiting for its ":" survives a nested block, as in cond ? { a: 1 } : {}.
      const frame = { fn: -1, prevFn: currentFn, ctrl, savedPending: pending };
      if (ctrl) {
        ctrlDepth++;
        if (currentFn >= 0) {
          const f = fns[currentFn];
          if (f) f.maxNesting = Math.max(f.maxNesting, ctrlDepth - f.ctrlBase);
        }
      }
      if (info.kind === "fn") {
        const line = lineAt(tp[info.nameIdx] ?? 0);
        fns.push({ name: info.name, line, endLine: line, cyclomatic: 1, maxNesting: 0, ctrlBase: ctrlDepth });
        frame.fn = fns.length - 1;
        currentFn = frame.fn;
      }
      frames.push(frame);
      pending = 0;
    } else if (t === "}") {
      const fr = frames.pop();
      if (fr) {
        closeFrame(fr, lineAt(tp[k] ?? 0));
        pending = fr.savedPending;
      } else {
        pending = 0;
      }
    } else if (t === ";") {
      pending = 0;
    } else if (isName(t) && decisionWords.has(t) && at(tt, k - 1) !== "." && at(tt, k - 1) !== "?.") {
      // A property or method named catch or if (x.catch(...)) is not a keyword.
      bump();
    } else if (t === "&&" || t === "??") {
      bump();
    } else if (t === "||") {
      // In Rust, || after an operand is a logical or. Otherwise it is an empty closure.
      const prev = at(st.tt, k - 1);
      if (lang !== "rs" || isName(prev) || prev === ")" || prev === "]") bump();
    } else if (t === "=>") {
      if (lang === "rs") bump();
    } else if (lang !== "rs" && t === "?") {
      // C# ?[ is a null-conditional index. ?: directly adjacent is an optional marker (a?: T), not a ternary.
      const nx = at(tt, k + 1);
      const adjacentColon = nx === ":" && (tp[k + 1] ?? -2) === (tp[k] ?? -1) + 1;
      const csNullIndex = lang === "cs" && nx === "[";
      // A nullable type (T?>, T?,) and a null-conditional (?[) are not ternaries. Neither is ?) ?; ?] ?= ?}.
      const notTernary = NOT_TERNARY_AFTER_QUESTION.has(nx);
      if (!csNullIndex && !adjacentColon && !notTernary) pending++;
    } else if (lang !== "rs" && t === ":") {
      if (pending > 0) {
        pending--;
        bump();
      }
    }
  }
  let fr = frames.pop();
  while (fr) {
    closeFrame(fr, lastLine);
    fr = frames.pop();
  }
  return fns;
}

interface FileAnalysis {
  functions: FunctionMetric[];
  balanced: boolean;
  /** Non-blank lines after comments are removed. */
  commentlessLines: string[];
  /** Number of lines that hold code (not only comments). */
  codeLines: number;
}

function lineStartOffsets(s: string): number[] {
  const starts = [0];
  let k = s.indexOf("\n");
  while (k >= 0) {
    starts.push(k + 1);
    k = s.indexOf("\n", k + 1);
  }
  return starts;
}

function analyzeFile(file: SourceFile, lang: Lang): FileAnalysis {
  const stripped = stripText(file.text, lang, file.path);
  const { tt, tp } = tokenize(stripped.code);
  const { match, balanced: bracketsBalanced } = matchBrackets(tt);
  const balanced = bracketsBalanced && stripped.balanced;
  const starts = lineStartOffsets(stripped.code);
  const lineAt = (offset: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const raw = analyzeTokens({ lang, tt, tp, match }, lineAt, starts.length);

  const commentless = blankRanges(file.text, stripped.comments);
  const commentlessLines = commentless.split("\n");
  const codeLines = commentlessLines.filter((l) => l.trim() !== "").length;
  return {
    functions: raw.map((fn) => ({
      file: file.path,
      name: fn.name,
      line: fn.line,
      endLine: fn.endLine,
      lines: fn.endLine - fn.line + 1,
      cyclomatic: fn.cyclomatic,
      maxNesting: fn.maxNesting,
    })),
    balanced,
    commentlessLines,
    codeLines,
  };
}

/** Lines kept for duplication: non-blank, non-import, whitespace collapsed. */
function isImportLine(norm: string): boolean {
  return (
    norm.startsWith("import ") ||
    norm.startsWith("import{") ||
    norm.startsWith('import"') ||
    norm.startsWith("export * from") ||
    norm.startsWith("export {") ||
    norm.startsWith("using ") ||
    norm.startsWith("use ") ||
    norm.startsWith("extern crate ") ||
    /^(const|let|var)\s+\S.*=\s*require\(/.test(norm)
  );
}

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let k = 0; k < text.length; k++) {
    h ^= text.charCodeAt(k);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

interface DuplicateResult {
  duplicatedLines: number;
  blocks: DuplicateBlock[];
}

/**
 * Longest block (in kept lines, at least `w`) that starts at every window start in
 * `group`. Each extra line must match in every occurrence and stay in its file.
 */
function extendBlock(group: number[], p: number, w: number, fileOf: number[], idOf: number[]): number {
  const m = idOf.length;
  let len = w;
  for (;;) {
    const rep = idOf[p + len];
    if (rep === undefined) return len;
    for (const start of group) {
      const q = start + len;
      if (q >= m || fileOf[q] !== fileOf[start] || idOf[q] !== rep) return len;
    }
    len++;
  }
}

/**
 * Exact duplicate search over kept code lines. A line is "covered" if it lies in
 * a window of MIN_DUPLICATE_LINES lines that occurs at least twice. Covered lines
 * are counted once each, so overlapping windows never double count.
 */
function findDuplicates(fileOf: number[], lineOf: number[], idOf: number[], fileNames: string[]): DuplicateResult {
  const w = MIN_DUPLICATE_LINES;
  const m = idOf.length;
  const keyAt = (p: number, len: number): string => idOf.slice(p, p + len).join(",");

  const groups = new Map<string, number[]>();
  const keys: (string | undefined)[] = new Array<string | undefined>(m);
  for (let p = 0; p + w <= m; p++) {
    if (fileOf[p] !== fileOf[p + w - 1]) continue;
    const key = keyAt(p, w);
    keys[p] = key;
    let group = groups.get(key);
    if (!group) {
      group = [];
      groups.set(key, group);
    }
    group.push(p);
  }

  // Covered lines: difference array over window starts.
  const diff = new Int32Array(m + 1);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const s of group) {
      diff[s] = (diff[s] ?? 0) + 1;
      diff[s + w] = (diff[s + w] ?? 0) - 1;
    }
  }
  let run = 0;
  let duplicatedLines = 0;
  for (let p = 0; p < m; p++) {
    run += diff[p] ?? 0;
    if (run > 0) duplicatedLines++;
  }

  const visited = new Uint8Array(m);
  const blocks: DuplicateBlock[] = [];
  for (let p = 0; p + w <= m; p++) {
    if (visited[p] === 1) continue;
    const key = keys[p];
    if (key === undefined) continue;
    const group = groups.get(key);
    if (!group || group.length < 2) continue;

    const len = extendBlock(group, p, w, fileOf, idOf);
    for (const s of group) {
      for (let t = s; t <= s + len - w; t++) visited[t] = 1;
    }

    // Report non-overlapping places only, so one block cannot overlap itself.
    const places: DuplicateBlock["places"] = [];
    let nextFree = -1;
    for (const s of group) {
      if (s < nextFree) continue;
      nextFree = s + len;
      places.push({
        file: fileNames[fileOf[s] ?? 0] ?? "",
        line: lineOf[s] ?? 0,
        endLine: lineOf[s + len - 1] ?? 0,
      });
    }
    if (places.length < 2) continue;
    blocks.push({ hash: fnv1a(keyAt(p, len)), lines: len, places });
  }
  blocks.sort((a, b) => b.lines - a.lines || a.hash.localeCompare(b.hash));
  return { duplicatedLines, blocks };
}

function emptyResult(status: "not_measured", notes: string[], unsupported: number): CodeMetrics {
  return {
    status,
    filesMeasured: 0,
    filesUnsupported: unsupported,
    codeLines: 0,
    functions: [],
    functionCount: 0,
    complexOver: 0,
    longOver: 0,
    duplicatedLines: 0,
    duplicatedPct: null,
    duplicates: [],
    notes: [NOTE_APPROXIMATE, ...notes],
  };
}

/** All functions in one file, uncapped. Used by checks that compare against an external parser. */
export function functionsOfFile(file: SourceFile): FunctionMetric[] {
  const lang = langOf(file.path);
  if (lang === null) return [];
  return analyzeFile(file, lang).functions;
}

/**
 * Measures cyclomatic complexity, long functions and duplicated code.
 * Supported: TypeScript, TSX, JavaScript, JSX, C# and Rust. Other files are counted
 * as unsupported. With no supported file the result is not_measured, and
 * duplicatedPct is null (never 0 or 100 for an unmeasured result).
 */
export function measureCode(files: SourceFile[]): CodeMetrics {
  if (files.length === 0) {
    return emptyResult("not_measured", ["No files were given, so nothing was measured."], 0);
  }

  const analysed: { file: SourceFile; lang: Lang }[] = [];
  let unsupported = 0;
  let dropped = 0;
  let totalChars = 0;
  for (const file of files) {
    const lang = langOf(file.path);
    if (lang === null) {
      unsupported++;
      continue;
    }
    if (
      analysed.length >= MAX_FILES ||
      file.text.length > MAX_FILE_CHARS ||
      totalChars + file.text.length > MAX_TOTAL_CHARS
    ) {
      dropped++;
      continue;
    }
    totalChars += file.text.length;
    analysed.push({ file, lang });
  }

  if (analysed.length === 0) {
    const why =
      unsupported > 0
        ? "No supported file was given. Supported: TypeScript, JavaScript, C# and Rust."
        : "No supported file was given.";
    const capNote =
      dropped > 0 ? [`${dropped} file(s) were over the size or count limits and were not measured.`] : [];
    return emptyResult("not_measured", [why, ...capNote], unsupported);
  }

  const functions: FunctionMetric[] = [];
  const unbalanced: string[] = [];
  let codeLines = 0;
  let codeLinesDup = 0;
  let dupSkipped = 0;
  let keptTotal = 0;
  const dupFileNames: string[] = [];
  const keptFile: number[] = [];
  const keptLine: number[] = [];
  const keptId: number[] = [];
  const idByLine = new Map<string, number>();

  for (const { file, lang } of analysed) {
    const analysis = analyzeFile(file, lang);
    functions.push(...analysis.functions);
    if (!analysis.balanced) unbalanced.push(file.path);
    codeLines += analysis.codeLines;

    const kept: { line: number; norm: string }[] = [];
    for (let k = 0; k < analysis.commentlessLines.length; k++) {
      const norm = (analysis.commentlessLines[k] ?? "").replace(/\s+/g, " ").trim();
      if (norm === "" || isImportLine(norm)) continue;
      kept.push({ line: k + 1, norm });
    }

    if (keptTotal + kept.length > MAX_DUPLICATE_LINES) {
      dupSkipped++;
      continue;
    }
    keptTotal += kept.length;
    codeLinesDup += analysis.codeLines;
    const fileIndex = dupFileNames.length;
    dupFileNames.push(file.path);
    for (const k of kept) {
      let id = idByLine.get(k.norm);
      if (id === undefined) {
        id = idByLine.size;
        idByLine.set(k.norm, id);
      }
      keptFile.push(fileIndex);
      keptLine.push(k.line);
      keptId.push(id);
    }
  }

  functions.sort(
    (a, b) =>
      b.cyclomatic - a.cyclomatic ||
      b.lines - a.lines ||
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      a.line - b.line,
  );
  let complexOver = 0;
  let longOver = 0;
  for (const f of functions) {
    if (f.cyclomatic > CYCLOMATIC_LIMIT) complexOver++;
    if (f.lines > LONG_FUNCTION_LINES) longOver++;
  }

  const dup = findDuplicates(keptFile, keptLine, keptId, dupFileNames);
  const duplicatedPct =
    codeLinesDup === 0 ? null : Math.round((dup.duplicatedLines / codeLinesDup) * 1000) / 10;

  const notes: string[] = [NOTE_APPROXIMATE, NOTE_COMPLEXITY, NOTE_FUNCTIONS, NOTE_DUPLICATES, NOTE_SCOPE];
  if (analysed.some((a) => a.lang === "js")) notes.push(NOTE_JSX);
  if (unsupported > 0) {
    notes.push(`${unsupported} file(s) in other languages were skipped. Only TypeScript, JavaScript, C# and Rust are measured.`);
  }
  if (unbalanced.length > 0) {
    notes.push(
      `Brackets did not balance in ${unbalanced.length} file(s), so their figures are partial: ${unbalanced.join(", ")}.`,
    );
  }
  if (dropped > 0) {
    notes.push(
      `${dropped} file(s) were not measured: over ${MAX_FILES} files, over ${MAX_FILE_CHARS} characters each, or over ${MAX_TOTAL_CHARS} characters in total.`,
    );
  }
  if (dupSkipped > 0) {
    notes.push(
      `Duplication used the first ${MAX_DUPLICATE_LINES} code lines. ${dupSkipped} file(s) were left out of the duplicate search.`,
    );
  }
  if (functions.length > MAX_FUNCTIONS_REPORTED) {
    notes.push(
      `The functions list shows the ${MAX_FUNCTIONS_REPORTED} worst of ${functions.length}. The counts cover all of them.`,
    );
  }
  if (dup.blocks.length > MAX_DUPLICATE_BLOCKS_REPORTED) {
    notes.push(
      `The duplicates list shows the ${MAX_DUPLICATE_BLOCKS_REPORTED} largest of ${dup.blocks.length} blocks.`,
    );
  }

  const out: CodeMetrics = {
    status: dropped > 0 || dupSkipped > 0 || unbalanced.length > 0 ? "partial" : "measured",
    filesMeasured: analysed.length,
    filesUnsupported: unsupported,
    codeLines,
    functions: functions.slice(0, MAX_FUNCTIONS_REPORTED),
    functionCount: functions.length,
    complexOver,
    longOver,
    duplicatedLines: dup.duplicatedLines,
    duplicatedPct,
    duplicates: dup.blocks.slice(0, MAX_DUPLICATE_BLOCKS_REPORTED),
    notes,
  };
  // Keep the full lists beside the result, for identity-stable findings. Not part of the result shape.
  UNCAPPED.set(out, { functions, duplicates: dup.blocks });
  return out;
}

/** Every function and duplicate block measured, not the capped lists in CodeMetrics. */
export function uncappedLists(m: CodeMetrics): { functions: FunctionMetric[]; duplicates: DuplicateBlock[] } {
  return UNCAPPED.get(m) ?? { functions: m.functions, duplicates: m.duplicates };
}
