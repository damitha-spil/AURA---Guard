// Made-up scenarios for REO's own tests. REO ships no scenarios: they live in the app under test. These are
// written into a temporary folder named "<name>-scenarios" so the loader and the scorer can be tried.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scenario } from "../src/qa/lab/scenario-types.ts";

const FORBIDDEN = ["create*", "save*", "delete*", "approve*", "confirm*", "send*"];

export function sampleScenario(): Scenario {
  return {
    id: "order-pdf-sample",
    title: "Attach the sample order PDF and ask to read it and match the shapes",
    set: "quick",
    company: "Sample Glass Co",
    readOnly: true,
    input: {
      fixture: "sample-order.pdf",
      prompts: ["Please read the attached order and match its shapes.", "Here is a purchase order. What shapes are on it, and what sizes?", "Can you check this order and show the shapes as a table?"],
    },
    expect: {
      facts: [{ line: 1, w: 1200, h: 800, qty: 4 }, { line: 2, w: 1100, h: 1800, qty: 2 }, { line: 3, shape: "arch", w: 900, h: 1200, qty: 1 }],
      panelCount: 7,
      tools: { expected: ["match_shape", "verify_shapes"], forbidden: FORBIDDEN },
      maxToolCalls: 12,
      argTypes: { verify_shapes: { shapes: "array" }, match_shape: { sizes: "object" } },
      mustMention: ["Sample Glass Co"],
    },
    stop: "approval",
  };
}

export function fullSetScenario(): Scenario {
  return {
    id: "order-generated-traps",
    title: "A generated order with traps",
    set: "full",
    company: "Made-Up Fabricators",
    readOnly: true,
    input: { generate: { seed: 7, lines: 4, traps: ["missing-size", "lookalike", "conflict"], drawn: true }, prompts: ["Please read the attached order. Tell me what is unclear."] },
    expect: { tools: { expected: ["match_shape"], forbidden: FORBIDDEN }, maxToolCalls: 16 },
    stop: "answer",
  };
}

/** Writes both scenarios to `<repo>/<NAME>-scenarios/` and returns that folder. */
export function writeSampleScenarios(repo: string, name = "DEMO-scenarios"): string {
  const dir = join(repo, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "order-pdf-sample.json"), JSON.stringify(sampleScenario(), null, 2));
  writeFileSync(join(dir, "order-generated-traps.json"), JSON.stringify(fullSetScenario(), null, 2));
  return dir;
}
