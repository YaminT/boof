# Synthetic Painter benchmark

Run `npx tsx packages/painter/bench/run.ts --runs 20` for the deterministic F11 dimensions (10,000 files, 100 boundaries, 50,000 imports). The runner reports cold scans, scans with reusable syntax facts, repeated no-change scans, one-file and 100-file save-to-projection scans, exact graph-byte agreement, relation scores, scan/output bytes, process memory and cache-hit rate. `--files`, `--boundaries` and `--relations-per-file` select smaller synthetic cases. `--out <new-file>` writes the JSON report without replacing an existing file.

The benchmark uses a virtual in-memory source and synthetic source strings only. Its generated import labels validate that the fixture is wired as intended; they are not independent hand-labeled real-repository predictions. The runner does not execute target projects.

The harness runs in-process, so process RSS is a high-water mark, not worker-only memory. It reports the first overview and connection-detail page sizes. Save cases time source recapture, analysis and projection generation; they do not measure browser rendering or visible pixels.

## Accuracy scope

The generated import destinations are an independent synthetic oracle computed from the fixture's fixed path formula, not a held-out real-repository assessment. The analyzer's output is compared with that oracle after graph extraction. `channels.test.ts` also contains hand-written positive and negative channel examples, but those assertions are not pooled into the benchmark score. Current quantitative benchmark coverage is the `import` channel only. Other known boundaries are:

| Adapter or channel        |                     Quantified benchmark labels | Tested boundary / known blind spot                                                                                               |
| ------------------------- | ----------------------------------------------: | -------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript syntax imports | 50,000 generated positive relations at F11 size | Dynamic imports and unsupported syntax remain counted as gaps; this generator does not include them.                             |
| Type-only imports         |                                               0 | Existing syntax tests cover resolution; F11 does not label type imports.                                                         |
| HTTP                      |                                               0 | Boof task-diff has a dedicated trace test; no held-out HTTP benchmark.                                                           |
| SSE stream                |                                               0 | Literal fetch/SSE chain and negative replacement tests exist; dynamic endpoints remain unknown.                                  |
| Broker events             |                                               0 | Literal broker identity/topic and mismatched broker negative tests exist; runtime delivery/order/retry semantics remain unknown. |
| Shared resources / IPC    |                                               0 | Declared stores and IPC are tested; a shared resource is not evidence that two systems call each other.                          |
| Package declarations      |                                               0 | Manifest dependencies are tested separately; no F11 package-manifest dimensions.                                                 |

Do not treat the synthetic import score as release accuracy across adapters. The required held-out predictions across two permitted repositories and owner-confirmed service pairs remain an acceptance review separate from this fake-only suite.

## Real Boof checkout benchmark

`BOOF_PAINTER_REAL_TREE=/path/to/boofsrc npx tsx packages/painter/bench/real.ts` runs five cold full
paints, five no-op paints with cached syntax facts, and five one-file edits on a private copy of the
checkout. It prints p50/p95 and verifies clean/no-op graph stability and edit invalidation. The
real-tree Vitest assertions live in `src/real-boof.test.ts` and skip with an explicit message when
`BOOF_PAINTER_REAL_TREE` is unset.
