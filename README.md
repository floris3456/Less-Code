# Less Code

Reference implementation of the Less Code executable architecture
(canonical release `Phase_03_2026-08-19`, `ACCEPTED_IMMUTABLE`).

One deterministic, typed application IR is the sole source of truth for
domain models, UI, workflows, policies, integrations and deployment intent.
Compilers turn it into PostgreSQL schemas + RLS, APIs, UI bundles and
workflow plans. AI is an untrusted author governed by sealed ChangeSets.

## Packages

| Package | Contracts | Status |
|---|---|---|
| `packages/ir-kernel` | P3-C-001..004 (envelope, extensions, LC-C14N-1, sharding) | failing-first test suite; implementation in progress |

## Development approach

Test vectors come first, implementation second. The kernel test suite encodes
the 20 executable P28-A closure cases (T01-T20) and the P40-B mutation
findings from the accepted Phase 3 evidence; the kernel is done when they are
green without weakening a single case.

Adopted components (per `00_Control/01_MVP_SCOPE_AND_ADOPTION_MAP.md`):
PostgreSQL 18 (system of record), PostgREST (API layer, forced-RLS pattern
validated in spike S01b), a wrapped Postgres-native job queue, Yjs (text
CRDT), OpenCode behind an `AgentAuthorRuntime` interface (AI substrate,
comparative spike S03/S03b).

Project governance, decisions, contracts and evidence live in the Less Code
Google Drive workspace (`00_Control/PROJECT.json` is the manifest); an
agent-queryable conversion is maintained in `60_Derived/` there.

## License

Personal-use project; not currently licensed for distribution.
See `00_Control/00_MVP_ARCHITECTURE_AND_LICENSING_POLICY.md` in the project
workspace for the controlling policy.
