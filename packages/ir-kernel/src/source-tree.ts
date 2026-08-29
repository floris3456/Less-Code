/**
 * Layout-independent source-tree assembly (P3-C-004).
 *
 * A canonical package on disk is a `package.yaml` manifest plus one YAML
 * document per semantic object under `objects/`. The directory structure and
 * the file names are presentation: they carry no identity, no ordering and no
 * meaning. Two trees that shard the same objects differently assemble to the
 * same package graph and therefore to the same semantic hash.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { KernelError } from "./errors.js";
import {
  parseCanonicalYaml,
  toKernelPackage,
  type ValidatedKernelPackage,
} from "./graph.js";
import { compareCodePoints, isLcRecord } from "./value.js";

const MANIFEST = "package.yaml";
const OBJECTS_DIR = "objects";
const SHARD_SUFFIX = ".yaml";

/** Every `*.yaml` file below `root`, ordered by path. Order is non-semantic. */
function listShards(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.isFile() && entry.name.endsWith(SHARD_SUFFIX)) {
        found.push(path);
      }
    }
  };
  walk(root);
  return found.sort(compareCodePoints);
}

/**
 * Load a multi-file canonical package into a normalized package graph
 * (P3-C-004). Discovery order is deterministic but non-semantic: graph
 * normalization (P3-C-003) re-orders objects by stable ID before hashing.
 */
export function loadSourceTree(root: string): ValidatedKernelPackage {
  const manifestPath = join(root, MANIFEST);
  if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
    throw new KernelError(
      "LC_SOURCE_NOT_FOUND",
      `no package manifest at ${manifestPath}`,
    );
  }
  const header = parseCanonicalYaml(readFileSync(manifestPath, "utf8"), manifestPath);
  if (!isLcRecord(header)) {
    throw new KernelError("LC_ENVELOPE_INVALID", `${manifestPath}: expected a mapping`);
  }
  const headerKeys = Object.keys(header).sort(compareCodePoints);
  if (headerKeys.length !== 2 || headerKeys[0] !== "irVersion" || headerKeys[1] !== "package") {
    throw new KernelError(
      "LC_ENVELOPE_INVALID",
      `${manifestPath}: must contain exactly irVersion and package`,
    );
  }

  const objectsRoot = join(root, OBJECTS_DIR);
  const objects = (existsSync(objectsRoot) ? listShards(objectsRoot) : []).map((path) => {
    const shard = parseCanonicalYaml(readFileSync(path, "utf8"), path);
    if (!isLcRecord(shard)) {
      throw new KernelError("LC_ENVELOPE_INVALID", `${path}: object shard must be a mapping`);
    }
    return shard;
  });

  return toKernelPackage({
    irVersion: header["irVersion"]!,
    package: header["package"]!,
    objects,
  });
}
