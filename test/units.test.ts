import { describe, expect, it } from "vitest";
import { chunkMarkdown } from "../src/chunk";
import { fuse, isRelevant, keywordQuery, measure, nearest, normalize } from "../src/score";
import { checkSentences } from "../src/answer";
import { chatJson } from "../src/models";

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

describe("chunkMarkdown", () => {
  it("keeps the headings above each passage and links to them", () => {
    const passages = chunkMarkdown("Intro text.\n\n## Setup\n\nInstall it.\n\n### On Linux {#linux}\n\nUse apt.\n\n## Usage\n\nRun it.", { title: "Guide", url: "https://x.dev/" });
    expect(passages.map((p) => [p.section, p.text, p.url])).toEqual([
      ["", "Intro text.", "https://x.dev/"],
      ["Setup", "Install it.", "https://x.dev/#setup"],
      ["Setup > On Linux", "Use apt.", "https://x.dev/#linux"],
      ["Usage", "Run it.", "https://x.dev/#usage"],
    ]);
  });

  it("does not read a comment inside a code block as a heading", () => {
    const passages = chunkMarkdown("## Run\n\n```sh\n# not a heading\nls\n\npwd\n```", { title: "T" });
    expect(passages).toHaveLength(1);
    expect(passages[0]!.text).toContain("# not a heading\nls\n\npwd");
  });

  it("never makes a passage longer than the limit and loses no words", () => {
    const source = `${words(500)}\n\n${words(120)}. ${words(130)}.`;
    const passages = chunkMarkdown(source, { title: "T", maxWords: 100 });
    expect(Math.max(...passages.map((p) => p.text.split(/\s+/).length))).toBeLessThanOrEqual(114);
    expect(passages.map((p) => p.text).join(" ").split(/\s+/)).toHaveLength(750);
  });
});

describe("ranking", () => {
  it("puts a passage found by both searches above one found by a single search", () => {
    expect(fuse([[1, 2, 3], [4, 2]]).map((x) => x.id)).toEqual([2, 1, 4, 3]);
  });

  it("finds the closest vectors", () => {
    const rows = [[1, 0], [0, 1], [1, 1]].map(normalize);
    const matrix = Float32Array.from(rows.flatMap((r) => [...r]));
    expect(nearest(matrix, [10, 20, 30], normalize([1, 0.1]), 2).map((x) => x.id)).toEqual([10, 30]);
  });

  it("turns a question into a safe full-text query", () => {
    expect(keywordQuery('How do I "drop" the pod*? NEAR(x)')).toBe('"drop" OR "pod" OR "near"');
    expect(keywordQuery("who is it")).toBe('"who" OR "is" OR "it"');
    expect(keywordQuery("পড কীভাবে বন্ধ হয়")).toContain('"কীভাবে"');
    expect(keywordQuery("???")).toBe("");
  });

  it("calculates the metrics by hand-checked values", () => {
    const m = measure([
      { ranked: [1, 2, 3], relevant: new Set([1]) },
      { ranked: [9, 8, 7, 1], relevant: new Set([1]) },
      { ranked: [5], relevant: new Set([1]) },
      { ranked: [1, 5, 2], relevant: new Set([1, 2]) },
    ]);
    expect(m.hit1).toBe(0.5);
    expect(m.hit5).toBe(0.75);
    expect(m.mrr10).toBeCloseTo((1 + 0.25 + 0 + 1) / 4);
    expect(m.ndcg10).toBeCloseTo((1 + 1 / Math.log2(5) + 0 + 1.5 / (1 + 1 / Math.log2(3))) / 4);
  });

  it("matches evidence without caring about case, spacing or Markdown", () => {
    const passage = { title: "Pods", section: "Limits", text: "The `backoffLimit`\nis  set to **6**." };
    expect(isRelevant({ q: "", evidence: ["BackoffLimit is set to 6"] }, passage)).toBe(true);
    expect(isRelevant({ q: "", evidence: ["backofflimit"], sections: ["Requests"] }, passage)).toBe(false);
  });
});

describe("checkSentences", () => {
  const passages = [{ title: "T", section: "S", text: "The limit is 1,000 pods.", url: "" }];
  it("accepts a figure from the cited passage", () => {
    expect(checkSentences([{ text: "Up to 1000 pods [1].", sources: [1] }], passages)).toEqual([{ text: "Up to 1000 pods.", sources: [1] }]);
  });
  it("removes source numbers that were written after the sentence, but keeps real figures", () => {
    const texts = checkSentences([{ text: "Up to 1000 pods. 1, 2", sources: [1] }, { text: "The limit is 1000", sources: [1] }], passages).map((s) => s.text);
    expect(texts).toEqual(["Up to 1000 pods.", "The limit is 1000"]);
  });
  it("flags invented figures and missing sources", () => {
    const [figure, source] = checkSentences([{ text: "Up to 500 pods.", sources: [1] }, { text: "It is fast.", sources: [7] }], passages);
    expect(figure!.warning).toContain("500");
    expect(source!.warning).toBeTruthy();
  });
});

describe("chatJson", () => {
  it("asks the other model when the first reply cannot be read", async () => {
    const asked: string[] = [];
    const ai = { run: async (model: string) => (asked.push(model), { choices: [{ message: { content: asked.length === 1 ? '{"a": [1, 1, 1' : '{"a": 2}' } }] }) };
    expect(await chatJson(ai, "", "", {})).toEqual({ a: 2 });
    expect(new Set(asked).size).toBe(2);
  });
});
