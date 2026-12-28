import { posix } from "node:path";
import type { EvidenceGraphV2, VirtualEntry, VirtualSource } from "../contracts.js";

export type LabeledRelation = { channel: string; from: string; to: string };
export type F11Fixture = {
  source: VirtualSource;
  files: ReadonlyMap<string, Uint8Array>;
  labels: LabeledRelation[];
  expectedRelations: LabeledRelation[];
};
export type F11Options = {
  files?: number;
  boundaries?: number;
  relationsPerFile?: number;
  shuffleSeed?: number;
};

function seededShuffle<T>(items: T[], seed: number): T[] {
  let state = seed >>> 0;
  const result = [...items];
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

export function createF11Fixture(options: F11Options = {}): F11Fixture {
  const fileCount = options.files ?? 10_000;
  const boundaryCount = options.boundaries ?? 100;
  const relationCount = options.relationsPerFile ?? 5;
  if (
    !Number.isInteger(fileCount) ||
    fileCount < 1 ||
    !Number.isInteger(boundaryCount) ||
    boundaryCount < 1 ||
    !Number.isInteger(relationCount) ||
    relationCount < 0 ||
    relationCount > fileCount
  )
    throw new Error("Invalid synthetic F11 dimensions");

  const files = new Map<string, Uint8Array>();
  const expectedRelations: LabeledRelation[] = [];
  for (let i = 0; i < fileCount; i++) {
    const from = `boundary-${String(i % boundaryCount).padStart(3, "0")}/file-${String(i).padStart(5, "0")}.ts`;
    const imports: string[] = [];
    for (let offset = 1; offset <= relationCount; offset++) {
      const targetIndex = (i + offset * 37) % fileCount;
      const to = `boundary-${String(targetIndex % boundaryCount).padStart(3, "0")}/file-${String(targetIndex).padStart(5, "0")}.ts`;
      const specifier = posix.relative(posix.dirname(from), to).replace(/\.ts$/, "");
      imports.push(`import "${specifier.startsWith(".") ? specifier : `./${specifier}`}";`);
      expectedRelations.push({ channel: "import", from, to });
    }
    files.set(
      from,
      new TextEncoder().encode(`${imports.join("\n")}\nexport const item${i} = ${i};\n`),
    );
  }
  const order = [...files.keys()];
  const entries =
    options.shuffleSeed === undefined ? order : seededShuffle(order, options.shuffleSeed);
  const source: VirtualSource = {
    async *entries(signal: AbortSignal): AsyncIterable<VirtualEntry> {
      for (const path of entries) {
        if (signal.aborted) throw new Error("Synthetic F11 capture cancelled");
        yield { path, size: files.get(path)!.byteLength };
      }
    },
    async read(entry: VirtualEntry): Promise<Uint8Array> {
      const bytes = files.get(entry.path);
      if (!bytes) throw new Error("Unknown synthetic F11 path");
      return bytes;
    },
  };
  return { source, files, labels: expectedRelations, expectedRelations };
}

export function scoreLabeledRelations(
  predictions: readonly LabeledRelation[],
  labels: readonly LabeledRelation[],
): Array<{
  channel: string;
  truePositive: number;
  falsePositive: number;
  falseNegative: number;
  precision: number;
  recall: number;
}> {
  const key = (item: LabeledRelation) => `${item.channel}\0${item.from}\0${item.to}`;
  const channels = [...new Set([...labels, ...predictions].map((item) => item.channel))].sort();
  return channels.map((channel) => {
    const expectedChannel = new Set(labels.filter((item) => item.channel === channel).map(key));
    const observedChannel = new Set(
      predictions.filter((item) => item.channel === channel).map(key),
    );
    let truePositive = 0;
    for (const item of observedChannel) if (expectedChannel.has(item)) truePositive++;
    const falsePositive = observedChannel.size - truePositive;
    const falseNegative = expectedChannel.size - truePositive;
    return {
      channel,
      truePositive,
      falsePositive,
      falseNegative,
      precision: observedChannel.size ? truePositive / observedChannel.size : 1,
      recall: expectedChannel.size ? truePositive / expectedChannel.size : 1,
    };
  });
}

export function graphImportRelations(graph: EvidenceGraphV2): LabeledRelation[] {
  const paths = new Map(graph.evidence.map((item) => [item.id, item.path]));
  const files = new Map(
    graph.nodes
      .filter((node) => node.kind === "file")
      .map((node) => [node.id, paths.get(node.evidence[0] ?? "") ?? node.label]),
  );
  return graph.relations
    .filter((relation) => relation.kind === "import" || relation.kind === "import-type")
    .flatMap((relation) => {
      const from = files.get(relation.from);
      const to = files.get(relation.to);
      return from && to ? [{ channel: relation.kind, from, to }] : [];
    });
}
