/**
 * Differential parity against the P28-A Python reference implementation.
 *
 * `test/fixtures/differential/corpus.json` is a committed, deterministically
 * generated corpus concentrated on the surfaces where a hand-written port of
 * PyYAML's emitter can silently disagree with it: double-quoted fold
 * boundaries at `width=100`, escape selection, astral characters, combining
 * marks, U+2028/U+2029, NBSP, NEL, BOM and control characters, empty / long /
 * multiline mapping keys, arbitrary-precision integers, typed scaled decimals
 * and the `objects` / `refs` shapes that graph normalization re-orders.
 *
 * `golden.json` records what the *reference* produces for each vector — the
 * canonical YAML bytes, the semantic hash and the source hash. It was
 * produced by running the reference read-only; see `PROVENANCE.md` in the
 * fixture directory for the generator, seed, reference version and date.
 *
 * These are golden vectors: if a case fails, the TypeScript kernel is wrong.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  canonicalSourceHash,
  canonicalYaml,
  semanticHash,
  type LcValue,
} from "../src/index.ts";

const DIR = fileURLToPath(new URL("./fixtures/differential/", import.meta.url));

type CorpusVector = { readonly id: string; readonly value: unknown };
type Corpus = {
  readonly seed: number;
  readonly count: number;
  readonly vectors: readonly CorpusVector[];
};
type GoldenEntry = {
  readonly yaml: string;
  readonly semanticHash: string;
  readonly sourceHash: string;
};
type Golden = {
  readonly reference: Readonly<Record<string, string>>;
  readonly seed: number;
  readonly count: number;
  readonly vectors: Readonly<Record<string, GoldenEntry>>;
};

const readJson = <T>(name: string): T =>
  JSON.parse(readFileSync(`${DIR}${name}`, "utf8")) as T;

const corpus = readJson<Corpus>("corpus.json");
const golden = readJson<Golden>("golden.json");

/**
 * Decode the corpus JSON encoding into the LC-C14N-1 value domain.
 * `{"$int": "<digits>"}` is an arbitrary-precision integer; everything else
 * is itself. See the generator for the encoding contract.
 */
function decode(node: unknown): LcValue {
  if (node === null) return null;
  if (Array.isArray(node)) return node.map((item) => decode(item));
  if (typeof node === "object") {
    const record = node as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === "$int" && typeof record["$int"] === "string") {
      return BigInt(record["$int"]);
    }
    const out: Record<string, LcValue> = {};
    for (const key of keys) out[key] = decode(record[key]);
    return out;
  }
  if (typeof node === "number") {
    throw new Error("corpus contains a raw number; integers use the $int encoding");
  }
  return node as LcValue;
}

/** Vector ids grouped by their leading path segment. */
const categories = [...new Set(corpus.vectors.map((v) => v.id.split("/")[0]!))].sort();

describe("differential parity with the P28-A reference", () => {
  it("corpus and golden outputs agree on seed and inventory", () => {
    expect(corpus.vectors).toHaveLength(corpus.count);
    expect(golden.count).toBe(corpus.count);
    expect(golden.seed).toBe(corpus.seed);
    expect(corpus.count).toBeGreaterThanOrEqual(300);
    // Every corpus vector has a recorded reference output and vice versa.
    expect(Object.keys(golden.vectors).sort()).toEqual(
      corpus.vectors.map((v) => v.id).sort(),
    );
    // The reference the goldens came from is the recorded P28-A runtime.
    expect(golden.reference["PyYAML"]).toBe("6.0.3");
  });

  for (const category of categories) {
    const group = corpus.vectors.filter((v) => v.id.startsWith(`${category}/`));

    it(`${category}: canonical YAML, semantic hash and source hash match the reference (${group.length} vectors)`, () => {
      expect(group.length).toBeGreaterThan(0);
      for (const vector of group) {
        const expected = golden.vectors[vector.id];
        expect(expected, vector.id).toBeDefined();
        const value = decode(vector.value);
        expect(canonicalYaml(value), `${vector.id} :: canonical YAML`).toBe(expected!.yaml);
        expect(semanticHash(value), `${vector.id} :: semantic hash`).toBe(
          expected!.semanticHash,
        );
        expect(canonicalSourceHash(value), `${vector.id} :: source hash`).toBe(
          expected!.sourceHash,
        );
      }
    });
  }
});
