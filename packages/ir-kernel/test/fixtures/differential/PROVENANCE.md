# Provenance: IR Kernel Differential Corpus & Golden Vectors

New evidence produced for the IR kernel hardening pass. It sits alongside —
and does not modify — the accepted, immutable P28-A evidence in
`../p28a/`.

- **Generated**: `2026-08-30`
- **Corpus**: `corpus.json` — 442 vectors
- **Golden outputs**: `golden.json` — 442 × (canonical YAML, semantic hash,
  source hash)

## Generators

| File | Role |
|---|---|
| `../../tools/generate-differential-corpus.mjs` | Generates `corpus.json`. Deterministic; fixed seed. |
| `../../tools/generate-differential-golden.py` | Runs the P28-A reference over `corpus.json` and records `golden.json`. |

```
node test/tools/generate-differential-corpus.mjs
python3 -m venv /tmp/lc-ref-venv
/tmp/lc-ref-venv/bin/pip install pyyaml==6.0.3 jsonschema==4.26.0
/tmp/lc-ref-venv/bin/python test/tools/generate-differential-golden.py
```

Both steps are byte-reproducible: re-running them over the committed inputs
reproduces the committed outputs exactly (verified).

- **Seed**: `0x1F3F0D21` (`524225825`), recorded in `corpus.json.seed` and
  echoed in `golden.json.seed`. Changing the seed invalidates every golden
  output. (Decimal corrected 2026-08-30: this line previously read
  `523372833`, a transcription error in this provenance note only. The
  hexadecimal spelling is authoritative — it is the literal in
  `../../tools/generate-differential-corpus.mjs` — and `0x1F3F0D21` is
  `524225825`, which is what both `corpus.json` and `golden.json` already
  record. No generated artefact changed.)
- **PRNG**: `mulberry32`, implemented inline in the generator. No clock, no
  environment, no host collation, no external dependency.

## Reference implementation

The golden outputs are what the **Python reference** produces, not what the
TypeScript kernel produces. The reference was imported read-only from the
accepted evidence tree.

| Item | Value |
|---|---|
| Reference source | `test/fixtures/p28a/reference/lc_ir` (unmodified) |
| Entry points | `lc_ir.canonical.canonical_yaml_bytes`, `.semantic_hash`, `.source_hash` |
| Python | 3.13.5, CPython |
| PyYAML | 6.0.3 |
| jsonschema | 4.26.0 (imported transitively by `lc_ir/__init__.py`) |

Python 3.13.5 / PyYAML 6.0.3 are exactly the versions recorded in
`../p28a/raw/runtime_versions.json`, so the goldens are pinned to the same
runtime as the accepted P28-A canonical hashes.

The TypeScript side that must reproduce them: `yaml` 2.9.0 on Node
v22.23.2 (`test/differential.spec.ts`).

## What the corpus covers

Vectors are grouped by the leading segment of their id:

| Group | Vectors | Surface |
|---|---|---|
| `scalar/` | 118 | null, booleans, arbitrary-precision integers, every risky character in isolation and padded, and strings that *look* like other YAML types (`012`, `true`, `~`, `19.99`, `<<`, …) |
| `fold/` | 119 | the `width=100` double-quoted fold: lengths 90–115, fold-point spaces at offsets 85–110, escapes and quotes straddling the fold column, astral / combining / NBSP / newline runs, folds nested in maps and sequences |
| `key/` | 28 | empty, space, lengths 1–200 around the 128-character simple-key budget, multiline (`\n`, NEL, U+2028), quotes, backslashes, astral and combining keys, `$`-prefixed keys, code-point ordering |
| `decimal/` | 14 | typed scaled decimals: zero, negatives, large coefficients, large scales, nested in maps and lists |
| `graph/` | 13 | empty collections, `objects` ordering by stable ID, `refs` ordering by the typed tuple, partial and missing sort keys, domain-owned list order |
| `generated/` | 150 | seeded random values combining all of the above to depth 3 |

## Strict-profile constraint

The corpus contains **only values that are valid under the strict LC-C14N-1
profile** implemented in `src/value.ts` and `src/yaml-profile.ts`. The
reference is more permissive (it accepts YAML 1.1 scalar spellings, arbitrary
`scale` magnitudes and so on); recording that permissive behaviour as golden
would pin behaviour this kernel deliberately rejects. The golden generator
fails loudly rather than recording a reference rejection, so a corpus vector
outside the profile cannot silently become an expectation.

The corpus is a *value* corpus, not a YAML-source corpus, so it exercises the
emitter and the hashes. The reader's strict profile is covered by the mutation
suite (`test/mutation.spec.ts`, cases M17–M21).

## Encoding

`corpus.json` is plain JSON with one extension, needed because JSON has no
arbitrary-precision integers:

```json
{"$int": "9007199254740993"}
```

is the integer 9007199254740993 (a `bigint` in TypeScript, an `int` in
Python). It is the only single-key `$int` map the generator emits and `$int`
is never used as an ordinary key. Typed scaled decimals use the same encoding
for `scale`:

```json
{"$type": "lc.decimal", "coefficient": "100000", "scale": {"$int": "2"}}
```

Both decoders are a dozen lines and are kept side by side: `decode()` in
`test/differential.spec.ts` and `decode()` in
`test/tools/generate-differential-golden.py`.

## Finding on first run

The first execution of `differential.spec.ts` against these goldens found a
real defect in the TypeScript emitter port: when a document's **root** node is
a plain scalar (`null`, a boolean or an integer), PyYAML leaves the document
open-ended and closes the stream with an explicit `...` marker, so the
reference emits `--- false\n...\n` where the port emitted `--- false\n`. The
port now mirrors PyYAML's `open_ended` bookkeeping
(`src/canonical-yaml.ts`). No P28-A fixture has a scalar root, so the
recorded P28-A hashes were unaffected — which is precisely why the corpus was
needed.
