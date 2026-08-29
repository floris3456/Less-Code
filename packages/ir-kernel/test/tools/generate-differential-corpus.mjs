/**
 * Generate the differential corpus for the IR kernel.
 *
 * The corpus is committed as data (`test/fixtures/differential/corpus.json`);
 * this script is committed so it can be re-derived. It is deterministic: a
 * fixed seed and a self-contained PRNG, no clock, no environment, no host
 * collation. Re-running it must reproduce the committed file byte for byte.
 *
 *     node test/tools/generate-differential-corpus.mjs
 *
 * The vectors deliberately concentrate on the surfaces where a hand-written
 * emitter port can silently disagree with PyYAML:
 *
 * - double-quoted fold boundaries around `width=100`, with and without spaces
 *   at the fold column, and with escapes straddling it;
 * - escape selection: the named escapes, `\xNN`, `\uNNNN`, `\UNNNNNNNN`;
 * - astral characters, combining marks, U+2028 / U+2029, NBSP, NEL, BOM,
 *   control characters and the printable-range boundaries;
 * - mapping keys: empty, very long (the 128-character simple-key budget),
 *   multiline, and non-ASCII (code-point ordering, not UTF-16);
 * - arbitrary-precision integers well past 2^53;
 * - typed scaled decimals;
 * - `objects` / `refs` shapes, which graph normalization re-orders.
 *
 * Encoding: the corpus is JSON, so arbitrary-precision integers are written
 * as `{"$int": "<digits>"}` (the only single-key `$int` map the generator
 * emits; `$int` is never used as an ordinary key). Everything else is plain
 * JSON. Decimal `scale` uses the same integer encoding.
 *
 * Only values that are valid under the *strict* LC-C14N-1 profile are
 * generated: no floats, no host containers, well-formed decimals only. The
 * reference is more permissive; encoding its permissive behaviour as golden
 * would defeat the purpose of the corpus.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Fixed seed. Changing it invalidates every committed golden output. */
const SEED = 0x1f3f0d21;

const OUT = fileURLToPath(new URL("../fixtures/differential/", import.meta.url));

/** mulberry32 — small, deterministic, no host dependencies. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = prng(SEED);
const pick = (items) => items[Math.floor(rand() * items.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

/** Arbitrary-precision integer encoding. */
const int = (n) => ({ $int: String(n) });

/** Typed scaled decimal encoding. */
const decimal = (coefficient, scale) => ({
  $type: "lc.decimal",
  coefficient,
  scale: int(scale),
});

/**
 * Characters that exercise the emitter's escape and printability branches.
 * Surrogate code points are excluded: they are not valid scalar values and
 * neither implementation can carry them losslessly.
 */
const RISKY_CHARS = [
  "\u0000", // \0
  "\u0007", // \a
  "\u0008", // \b
  "\u0009", // \t
  "\u000a", // \n
  "\u000b", // \v
  "\u000c", // \f
  "\u000d", // \r
  "\u001b", // \e
  "\u001f", // \x1F
  '"',
  "\\",
  "/",
  " ",
  "\u007f", // DEL — \x7F
  "\u0085", // NEL — \N
  "\u00a0", // NBSP — \_
  "\u2028", // LINE SEPARATOR — \L
  "\u2029", // PARAGRAPH SEPARATOR — \P
  "\ufeff", // BOM — always escaped
  "\u0301", // combining acute
  "\u00e9", // é (NFC)
  "\u4e2d", // 中
  "\ud7ff", // last char below the surrogate block
  "\ue000", // first private-use char
  "\ufffd", // replacement character
  "\uffff", // non-character, not printable
  "\u{1d400}", // astral: MATHEMATICAL BOLD CAPITAL A
  "\u{1f600}", // astral: emoji
  "\u{10ffff}", // last code point
  "a",
  "Z",
  "0",
  "-",
  ":",
  "#",
];

const ASCII_WORDS = [
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "value",
  "lorem ipsum",
  "a b c",
  "x",
];

const vectors = [];
const seenIds = new Set();

function add(id, value) {
  if (seenIds.has(id)) throw new Error(`duplicate vector id: ${id}`);
  seenIds.add(id);
  vectors.push({ id, value });
}

// ---------------------------------------------------------------- scalars

add("scalar/null", null);
add("scalar/true", true);
add("scalar/false", false);
add("scalar/empty-string", "");
add("scalar/space", " ");
for (const n of [
  "0",
  "1",
  "-1",
  "7",
  "-7",
  "9007199254740991",
  "9007199254740993",
  "-9007199254740993",
  "170141183460469231731687303715884105727",
  "-170141183460469231731687303715884105728",
  "123456789012345678901234567890123456789012345678901234567890",
]) {
  add(`scalar/int/${n}`, int(n));
}
RISKY_CHARS.forEach((ch, i) => {
  add(`scalar/char/${i}`, ch);
  add(`scalar/char-padded/${i}`, `pre${ch}post`);
});
for (const word of ASCII_WORDS) add(`scalar/word/${word}`, word);

// Strings that look like other YAML types but are strings in the value
// domain; the emitter must quote them back into strings.
for (const looksLike of [
  "012",
  "0b1010",
  "0o17",
  "0x1F",
  "1_000",
  "1:30",
  "true",
  "TrUe",
  "null",
  "~",
  "=",
  "<<",
  "19.99",
  ".inf",
  ".nan",
  "2001-12-14",
  "+5",
  "-0",
  "yes",
  "on",
  "",
]) {
  add(`scalar/looks-like/${JSON.stringify(looksLike)}`, looksLike);
}

// -------------------------------------------------------- fold boundaries

// A double-quoted scalar folds at column 100. Sweep lengths across the fold
// with the space (a legal fold point) placed at every offset that matters.
for (let length = 90; length <= 115; length += 1) {
  add(`fold/plain/${length}`, "a".repeat(length));
}
for (let length = 90; length <= 115; length += 1) {
  add(`fold/spaced/${length}`, `${"a".repeat(length)} tail`);
}
for (let offset = 85; offset <= 110; offset += 1) {
  add(`fold/space-at/${offset}`, `${"a".repeat(offset)} ${"b".repeat(40)}`);
}
for (let offset = 92; offset <= 108; offset += 1) {
  // An escape straddling the fold column: the escape is never split.
  add(`fold/escape-at/${offset}`, `${"a".repeat(offset)}\u{1f600}${"b".repeat(20)}`);
}
for (let offset = 94; offset <= 106; offset += 1) {
  add(`fold/quote-at/${offset}`, `${"a".repeat(offset)}"${"b".repeat(20)}`);
}
add("fold/many-spaces", `${"word ".repeat(60)}end`);
add("fold/leading-space-after-fold", `${"a".repeat(99)}  ${"b".repeat(30)}`);
add("fold/long-run", "x".repeat(1000));
add("fold/long-run-spaces", "xy ".repeat(200));
add("fold/astral-run", "\u{1d400}".repeat(120));
add("fold/combining-run", "e\u0301".repeat(90));
add("fold/nbsp-run", `${"a".repeat(95)}${"\u00a0".repeat(10)}${"b".repeat(20)}`);
add("fold/newline-run", `${"a".repeat(95)}\n${"b".repeat(30)}`);
add("fold/nested", { k: `${"a".repeat(120)} ${"b".repeat(30)}` });
add("fold/deeply-nested", { a: { b: { c: { d: `${"z".repeat(150)} tail` } } } });
add("fold/in-sequence", [`${"a".repeat(120)} ${"b".repeat(20)}`]);

// ------------------------------------------------------------------ keys

add("key/empty", { "": "v" });
add("key/space", { " ": "v" });
for (const length of [1, 100, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 200]) {
  add(`key/length/${length}`, { [`k${"e".repeat(length - 1)}`]: "v" });
}
add("key/multiline", { "line1\nline2": "v" });
add("key/nel", { "line1\u0085line2": "v" });
add("key/line-separator", { "line1\u2028line2": "v" });
add("key/quote", { 'has"quote': "v" });
add("key/backslash", { "has\\backslash": "v" });
add("key/astral", { "\u{1d400}": int("1") });
add("key/combining", { "e\u0301": int("1"), "\u00e9": int("2") });
add("key/ordering-astral", { "\uff5e": int("1"), "\u{1d400}": int("2"), z: int("3") });
add("key/ordering-ascii", { b: int("1"), A: int("2"), a: int("3"), "": int("4"), "-": int("5") });
add("key/dollar", { $type: "not-a-decimal-marker", $other: "v" });
add("key/control", { "\u0001": "v" });
add("key/long-and-multiline", { [`${"k".repeat(140)}\nmore`]: "v" });

// -------------------------------------------------------------- decimals

for (const [coefficient, scale] of [
  ["0", "0"],
  ["1", "0"],
  ["-1", "0"],
  ["100000", "2"],
  ["-12345", "3"],
  ["123450", "3"],
  ["1", "18"],
  ["-1", "18"],
  ["9007199254740993", "9"],
  ["123456789012345678901234567890", "30"],
  ["-123456789012345678901234567890", "0"],
]) {
  add(`decimal/${coefficient}/${scale}`, decimal(coefficient, scale));
}
add("decimal/in-map", { amount: decimal("100000", "2"), currency: "USD" });
add("decimal/in-list", [decimal("1", "1"), decimal("-1", "1"), decimal("0", "0")]);
add("decimal/nested", { a: { b: [{ c: decimal("42", "7") }] } });

// ------------------------------------------------------- graph structures

add("graph/empty-map", {});
add("graph/empty-list", []);
add("graph/empty-nested", { a: {}, b: [], c: [{}], d: [[]] });
add("graph/objects-order", {
  objects: [
    { id: "lc:object:c", name: "C" },
    { id: "lc:object:a", name: "A" },
    { id: "lc:object:b", name: "B" },
  ],
});
add("graph/objects-astral-ids", {
  objects: [
    { id: "lc:object:\u{1d400}", name: "astral" },
    { id: "lc:object:\uff5e", name: "bmp" },
  ],
});
add("graph/objects-no-id", { objects: [{ name: "A" }, { id: "lc:object:a" }] });
add("graph/refs-order", {
  refs: [
    { role: "b", target: "t2", expectedKind: "k", required: false },
    { role: "a", target: "t1", expectedKind: "k", required: true },
    { role: "a", target: "t1", expectedKind: "k", required: false },
    { role: "a", target: "t0", expectedKind: "k", required: true },
  ],
});
add("graph/refs-nested", {
  objects: [
    {
      id: "lc:object:z",
      refs: [
        { role: "z", target: "t", expectedKind: "k", required: true },
        { role: "a", target: "t", expectedKind: "k", required: true },
      ],
    },
  ],
});
add("graph/refs-partial", {
  refs: [{ role: "a" }, { target: "t" }, {}, { role: "a", target: "t" }],
});
add("graph/not-refs-at-top", { notRefs: [{ role: "z" }, { role: "a" }] });
add("graph/domain-list-order", { steps: ["third", "first", "second"] });
add("graph/deep-list", [[[[["deep"]]]]]);
add("graph/mixed", {
  irVersion: "1.0.0",
  objects: [
    {
      id: "lc:object:b",
      body: { amount: decimal("199", "2"), tags: ["z", "a"] },
      refs: [{ role: "r", target: "lc:object:a", expectedKind: "k", required: true }],
    },
    { id: "lc:object:a", body: {}, refs: [] },
  ],
});

// ----------------------------------------------------- generated vectors

/** A random risky string of `length` characters. */
function riskyString(length) {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += rand() < 0.55 ? pick(RISKY_CHARS) : String.fromCharCode(between(0x21, 0x7e));
  }
  return out;
}

/** A random key that can never collide with the `$int` integer encoding. */
function randomKey() {
  const style = rand();
  if (style < 0.12) return riskyString(between(1, 6));
  if (style < 0.2) return "";
  if (style < 0.28) return `k${"y".repeat(between(115, 135))}`;
  return `${pick(ASCII_WORDS).replace(/\s/g, "_")}${between(0, 99)}`;
}

function randomScalar() {
  const style = rand();
  if (style < 0.1) return null;
  if (style < 0.2) return rand() < 0.5;
  if (style < 0.4) {
    const digits = between(1, 40);
    let n = String(between(1, 9));
    for (let i = 1; i < digits; i += 1) n += String(between(0, 9));
    return int(rand() < 0.3 ? `-${n}` : n);
  }
  if (style < 0.5) {
    const digits = between(1, 12);
    let n = String(between(1, 9));
    for (let i = 1; i < digits; i += 1) n += String(between(0, 9));
    return decimal(rand() < 0.3 ? `-${n}` : n, String(between(0, 12)));
  }
  if (style < 0.75) return riskyString(between(0, 12));
  return riskyString(between(85, 130));
}

function randomValue(depth) {
  const style = rand();
  if (depth >= 3 || style < 0.5) return randomScalar();
  if (style < 0.75) {
    const items = [];
    for (let i = 0, n = between(0, 4); i < n; i += 1) items.push(randomValue(depth + 1));
    return items;
  }
  const record = {};
  for (let i = 0, n = between(0, 5); i < n; i += 1) {
    record[randomKey()] = randomValue(depth + 1);
  }
  return record;
}

for (let i = 0; i < 150; i += 1) {
  add(`generated/${String(i).padStart(3, "0")}`, randomValue(0));
}

vectors.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, "corpus.json"),
  `${JSON.stringify({ seed: SEED, count: vectors.length, vectors }, null, 2)}\n`,
  "utf8",
);
process.stdout.write(`wrote ${vectors.length} vectors to ${join(OUT, "corpus.json")}\n`);
