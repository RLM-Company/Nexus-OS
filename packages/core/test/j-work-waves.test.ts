import type { WorkDagNodeInput } from "@cosmora/contracts";
import { describe, expect, it } from "vitest";
import { computeExecutionWaves } from "../src/work-runtime/dag.js";

const node = (id: string, depends_on: string[] = []): WorkDagNodeInput => ({
  id,
  title: id,
  goal: id,
  depends_on,
  requires_critic: false
});

function reference(nodes: WorkDagNodeInput[]): string[][] {
  const remaining = [...nodes];
  const done = new Set<string>();
  const waves: string[][] = [];
  while (remaining.length) {
    const wave = remaining.filter((n) => n.depends_on.every((id) => done.has(id)));
    if (!wave.length) throw Error("DAG_CYCLE");
    waves.push(wave.map((n) => n.id));
    for (const n of wave) {
      done.add(n.id);
      remaining.splice(remaining.indexOf(n), 1);
    }
  }
  return waves;
}

describe("linear Work/STARS wave projection", () => {
  it("preserves rank and stable waves for varied valid graphs, including reverse input order", () => {
    let seed = 41;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let trial = 0; trial < 80; trial++) {
      const nodes = Array.from({ length: 1 + (random() % 32) }, (_, index) =>
        node(
          "n" + index,
          Array.from({ length: index }, (_, previous) => "n" + previous).filter(
            () => random() % 5 === 0
          )
        )
      );
      for (const ordered of [nodes, [...nodes].reverse()]) {
        const before = JSON.stringify(ordered);
        expect(computeExecutionWaves(ordered)).toEqual(reference(ordered));
        expect(JSON.stringify(ordered)).toBe(before);
      }
    }
  });

  it("retains validation of missing dependencies and cycles", () => {
    expect(() => computeExecutionWaves([node("a", ["b"])])).toThrow("DAG_DEPENDENCY_MISSING");
    expect(() => computeExecutionWaves([node("a", ["b"]), node("b", ["a"])])).toThrow(
      "DAG_CYCLE"
    );
  });
});
