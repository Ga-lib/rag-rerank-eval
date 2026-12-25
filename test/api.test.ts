import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const call = async (path: string, body?: unknown, method = body ? "POST" : "GET") => {
  const response = await (exports as unknown as { default: Fetcher }).default.fetch(`https://footnote.test${path}`, body ? { method, body: JSON.stringify(body) } : { method });
  return { status: response.status, body: (await response.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

describe("shared library", () => {
  it("finds the right passage and reports its place at each step", async () => {
    const { status, body } = await call("/api/ask", { question: "roll back to the previous revision" });
    expect(status).toBe(200);
    expect(body.passages).toBe(3);
    expect(body.hits[0]).toMatchObject({ title: "Deployments", ranks: { keywords: 1, reranked: 1 } });
  });

  it("answers with sources, removes bad source numbers and flags unsupported sentences", async () => {
    const { body } = await call("/api/ask", { question: "How long does a startup probe wait?" });
    expect(body.answered).toBe(true);
    expect(body.sentences[0]).toEqual({ text: "It waits 300 seconds.", sources: [1] });
    expect(body.sentences[1].warning).toContain("999");
    expect(body.sentences[2].warning).toBeTruthy();
    const judged = await call("/api/judge", { passages: [body.hits[0].id], sentences: [body.sentences[0]] });
    expect(judged.body.verdicts[0].verdict).toBe("supported");
  });

  it("writes no answer when no passage helps", async () => {
    const { body } = await call("/api/ask", { question: "zebra quantum pizza" });
    expect(body).toMatchObject({ answered: false, sentences: [], sourceCount: 0 });
  });

  it("runs the evaluation and keeps the result", async () => {
    let run = await call("/api/evaluation", {});
    expect(run.body).toMatchObject({ done: 9, evaluation: null });
    while (!run.body.evaluation) run = await call("/api/evaluation", {});
    expect(run.body.evaluation.systems).toHaveLength(5);
    expect(run.body.evaluation.details).toHaveLength(run.body.evaluation.questions);
    expect((await call("/api/evaluation")).body.evaluation.at).toBe(run.body.evaluation.at);
  });
});

describe("a visitor's own files", () => {
  const mine = "5b0c9c0e-5a56-4f7e-9d43-0a4b5f0f7a11";
  const other = "5b0c9c0e-5a56-4f7e-9d43-0a4b5f0f7a12";

  it("are searchable by their owner only", async () => {
    expect((await call("/api/ask", { question: "refund time", workspace: mine })).status).toBe(400);
    const added = await call(`/api/documents/${mine}`, { name: "shop.md", text: "# Refunds\n\nThe refund time is five working days after we get the parcel." });
    expect(added.body.documents).toEqual([{ name: "shop.md", passages: 1 }]);
    expect((await call("/api/ask", { question: "refund time", workspace: mine })).body.hits[0].section).toBe("Refunds");
    expect((await call("/api/ask", { question: "refund time", workspace: other })).status).toBe(400);
    expect((await call("/api/ask", { question: "refund time" })).body.hits.some((h: { section: string }) => h.section === "Refunds")).toBe(false);
  });

  it("are replaced on a second upload, limited to five and can be removed", async () => {
    const text = "This is a short text about the number of files.";
    for (let i = 0; i < 5; i++) expect((await call(`/api/documents/${other}`, { name: `f${i}`, text })).status).toBe(200);
    expect((await call(`/api/documents/${other}`, { name: "f0", text })).body.documents).toHaveLength(5);
    expect((await call(`/api/documents/${other}`, { name: "f9", text })).body.error).toContain("5 files");
    expect((await call(`/api/documents/${other}/f0`, undefined, "DELETE")).body.documents).toHaveLength(4);
  });
});

describe("bad requests", () => {
  it.each([
    ["/api/ask", { question: "x" }, 400],
    ["/api/ask", { question: "x".repeat(401) }, 400],
    ["/api/ask", { question: "valid question", workspace: "../kubernetes" }, 400],
    ["/api/documents/not-an-id", { name: "a", text: "long enough text to be accepted" }, 400],
    ["/api/nothing", { a: 1 }, 404],
  ])("%s is refused", async (path, body, status) => {
    const response = await call(path, body);
    expect(response.status).toBe(status);
    expect(response.body.error).toBeTruthy();
  });
});
