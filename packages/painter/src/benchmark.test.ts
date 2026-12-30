import { describe, expect, it } from "vitest";
import { createF11Fixture, scoreLabeledRelations } from "./bench/f11.js";

describe("P19 deterministic benchmark fixtures", () => {
  it("generates the same labeled F11 input regardless of iteration order", async () => {
    const first = createF11Fixture({ files: 12, boundaries: 3, relationsPerFile: 2 });
    const shuffled = createF11Fixture({
      files: 12,
      boundaries: 3,
      relationsPerFile: 2,
      shuffleSeed: 91,
    });

    expect(first.labels).toEqual(shuffled.labels);
    expect([...first.files.keys()].sort()).toEqual([...shuffled.files.keys()].sort());
    expect(first.expectedRelations).toHaveLength(24);
  });

  it("scores each channel against independent labels and leaves omitted positives visible", () => {
    const score = scoreLabeledRelations(
      [
        { channel: "import", from: "a", to: "b" },
        { channel: "http", from: "a", to: "c" },
      ],
      [
        { channel: "import", from: "a", to: "b" },
        { channel: "import", from: "b", to: "c" },
        { channel: "http", from: "a", to: "c" },
      ],
    );

    expect(score).toEqual([
      {
        channel: "http",
        truePositive: 1,
        falsePositive: 0,
        falseNegative: 0,
        precision: 1,
        recall: 1,
      },
      {
        channel: "import",
        truePositive: 1,
        falsePositive: 0,
        falseNegative: 1,
        precision: 1,
        recall: 0.5,
      },
    ]);
  });
});
