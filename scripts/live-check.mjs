// Checks the live site with real questions and prints a report. It also asks for a fresh evaluation, which the site keeps for a week.
// Usage: node scripts/live-check.mjs https://footnote.xahangalib19.workers.dev [number of answers to check]
const [base, limit = "4"] = process.argv.slice(2);
const post = async (path, body) => {
  const response = await fetch(base + path, { method: "POST", body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${data.error}`);
  return data;
};

let evaluation = null;
while (!evaluation) ({ evaluation } = await post("/api/evaluation", {})); // Each call does a few questions.
console.log(`Evaluation from ${evaluation.at}: ${evaluation.questions} questions, ${evaluation.passages} passages`);
console.table(Object.fromEntries(evaluation.systems.map((s) => [s.name, Object.fromEntries(Object.entries(s.metrics).map(([k, v]) => [k, Number(v.toFixed(2))]))])));
console.log(`::group::Raw results\nEVALUATION ${JSON.stringify(evaluation)}`);
const example = "My container keeps crashing and coming back. How long will the wait between restarts grow?";
console.log(`EXAMPLE ${JSON.stringify({ question: example, ...(await post("/api/ask", { question: example })) })}\n::endgroup::`);
const [fused, reranked] = [evaluation.systems[2], evaluation.systems.at(-1)];
if (reranked.metrics.mrr10 <= fused.metrics.mrr10) throw new Error("Reranking no longer improves the order.");

const questions = await (await fetch(`${base}/data/questions.json`)).json();
const spread = (list, n) => Array.from({ length: Math.min(n, list.length) }, (_, i) => list[Math.floor((i * list.length) / Math.min(n, list.length))]);
const tally = { answered: 0, refused: 0, sentences: 0, supported: 0, flagged: 0 };
const good = spread(questions.answerable.map((x) => x.q), Number(limit));
const bad = spread(questions.unanswerable, Math.ceil(Number(limit) / 2));
for (const question of good) {
  const a = await post("/api/ask", { question });
  console.log(`\nQ ${question}\nA ${a.sentences.map((s) => `${s.text} [${s.sources}]${s.warning ? ` (${s.warning})` : ""}`).join(" ") || "(no answer)"}`);
  if (!a.answered) continue;
  tally.answered++;
  const { verdicts } = await post("/api/judge", { sentences: a.sentences, passages: a.hits.slice(0, a.sourceCount).map((h) => h.id) });
  tally.sentences += verdicts.length;
  tally.supported += verdicts.filter((v) => v.verdict === "supported").length;
  tally.flagged += a.sentences.filter((s) => s.warning).length;
  for (const [i, v] of verdicts.entries()) if (v.verdict !== "supported") console.log(`  ${v.verdict}: ${a.sentences[i].text} (${v.reason})`);
}
for (const question of bad) {
  const a = await post("/api/ask", { question });
  if (!a.answered) tally.refused++;
  else console.log(`\nShould not answer: ${question}\nA ${a.sentences.map((s) => s.text).join(" ")}`);
}
// A visitor's own file, in a private library that expires by itself.
const workspace = crypto.randomUUID();
await post(`/api/documents/${workspace}`, { name: "shop.md", text: "# Returns\n\nWe refund the buyer within five working days after the parcel arrives back at our Dhaka store." });
const own = await post("/api/ask", { question: "When do I get my money back?", workspace });
console.log(`\nOwn file: ${own.sentences.map((x) => x.text).join(" ") || "(no answer)"}`);

console.log(`\nAnswered ${tally.answered} of ${good.length} questions that the documents cover.`);
console.log(`Declined ${tally.refused} of ${bad.length} questions that they do not cover.`);
console.log(`${tally.supported} of ${tally.sentences} sentences supported by their sources. ${tally.flagged} flagged by the figure check.`);
if (tally.refused < bad.length || tally.answered < good.length / 2 || !own.answered) process.exitCode = 1;
