import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const corpus = {
  version: "test",
  passages: [
    { title: "Probes", section: "Startup probe", text: "Startup probes protect slow applications. The kubelet waits 300 seconds.", url: "https://example.com/probes#startup" },
    { title: "Deployments", section: "Rolling back", text: "Run kubectl rollout undo to return to the previous revision.", url: "https://example.com/deployments#back" },
    { title: "Volumes", section: "emptyDir", text: "An emptyDir is empty scratch space that is deleted with the Pod.", url: "https://example.com/volumes#emptydir" },
  ],
};

/** Stands in for Workers AI, so the tests are free, fast and give the same result every time. */
const fakeModels = `
import { WorkerEntrypoint } from "cloudflare:workers";
const words = (t) => t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const vector = (t) => { const v = new Array(64).fill(0.001); for (const w of words(t)) { let h = 7; for (const c of w) h = (h * 31 + c.charCodeAt(0)) % 64; v[h] += 1; } return v; };
export default class extends WorkerEntrypoint {
  async run(model, input) {
    if (model.includes("bge-m3")) return { data: input.text.map(vector) };
    if (model.includes("rerank")) {
      const q = new Set(words(input.query));
      return { response: input.contexts.map((c, id) => ({ id, score: words(c.text).filter((w) => q.has(w)).length / 10 })) };
    }
    const prompt = input.messages[1].content;
    if (prompt.startsWith("Question: ")) {
      const [, question, rest] = /^Question: (.*?)\\n\\n([^]*)\\n\\nQuestion again/.exec(prompt);
      const q = new Set(words(question));
      const best = rest.split("\\n\\n").map((t, i) => [i + 1, words(t).filter((w) => w.length > 3 && q.has(w)).length]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
      return { choices: [{ message: { content: JSON.stringify({ best: [...best, 99] }) } }] };
    }
    const reply = prompt.startsWith("Claim")
      ? { results: [{ claim: 1, verdict: "supported", reason: "Stated." }] }
      : { answered: true, sentences: [{ text: "It waits 300 seconds [1].", sources: [1, 9] }, { text: "It waits 999 seconds.", sources: [1] }, { text: "Trust me.", sources: [] }] };
    return { choices: [{ message: { content: JSON.stringify(reply) } }] };
  }
}`;

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      miniflare: {
        compatibilityDate: "2026-12-01",
        durableObjects: { LIBRARY: { className: "Library", useSQLite: true } },
        ratelimits: { LIMITER: { namespace_id: "1", simple: { limit: 1000, period: 60 } } },
        serviceBindings: { AI: "models", ASSETS: () => Response.json(corpus) as never },
        workers: [{ name: "models", modules: true, compatibilityDate: "2026-12-01", script: fakeModels }],
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
