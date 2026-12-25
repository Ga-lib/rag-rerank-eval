const $ = (id) => document.getElementById(id);

/** Builds an element. Text always goes in as text, so document content can never run as code. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return node;
}

function svg(tag, props = {}, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { ...options, body: options.body && JSON.stringify(options.body), method: options.method ?? (options.body ? "POST" : "GET") });
  } catch {
    throw new Error("The server could not be reached. Check your connection and try again.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "Something went wrong. Please try again.");
  return data;
}

// ---- Which library ----

const EXAMPLES = [
  "How do I stop traffic reaching a pod that is up but not ready to serve yet?",
  "Are passwords stored in the cluster encrypted?",
  "Last night's scheduled task is still running. How do I skip the next one?",
  "What is the best laptop for running containers?",
];
let mine = false;
let documents = [];

/** This random ID is the only key to the visitor's files, so it stays in their browser. */
function workspace() {
  let id = null;
  try { id = localStorage.getItem("workspace"); } catch { /* Storage can be blocked. */ }
  id ??= workspace.id ?? crypto.randomUUID();
  workspace.id = id;
  try { localStorage.setItem("workspace", id); } catch { /* Keep it for this visit only. */ }
  return id;
}

function choose(useMine) {
  mine = useMine;
  $("use-shared").setAttribute("aria-pressed", String(!mine));
  $("use-mine").setAttribute("aria-pressed", String(mine));
  $("files").hidden = mine === false;
  $("try").hidden = mine;
  $("question").placeholder = mine ? "Ask about the files you added" : "My app takes minutes to boot and gets killed. What should I use?";
  if (mine) api(`/api/documents/${workspace()}`).then((d) => showDocuments(d.documents), (e) => ($("file-status").textContent = e.message));
}

function showDocuments(list) {
  documents = list;
  $("file-list").replaceChildren(...list.map((d) => h("li", {},
    h("span", {}, `${d.name} (${d.passages} ${d.passages === 1 ? "passage" : "passages"})`),
    h("button", { type: "button", className: "quiet", ariaLabel: `Remove ${d.name}`, onclick: async () => {
      try { showDocuments((await api(`/api/documents/${workspace()}/${encodeURIComponent(d.name)}`, { method: "DELETE" })).documents); } catch (e) { $("file-status").textContent = e.message; }
    } }, "Remove"))));
}

async function readFile(file) {
  if (!/\.pdf$/i.test(file.name)) return file.text();
  const pdf = await import("/vendor/pdf.min.mjs");
  pdf.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
  const doc = await pdf.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const { items } = await (await doc.getPage(n)).getTextContent();
    pages.push(`## Page ${n}\n\n${items.map((i) => i.str + (i.hasEOL ? "\n" : "")).join("")}`);
  }
  return pages.join("\n\n");
}

async function addFiles(files) {
  for (const file of files) {
    $("file-status").textContent = `Reading ${file.name}…`;
    try {
      const text = await readFile(file);
      if (!text.replace(/## Page \d+/g, "").trim()) throw new Error("it has no text. Scanned pages need text recognition first.");
      showDocuments((await api(`/api/documents/${workspace()}`, { body: { name: file.name.slice(0, 120), text } })).documents);
      $("file-status").textContent = `${file.name} is ready. Ask about it below.`;
    } catch (e) {
      $("file-status").textContent = `${file.name} was not added: ${e.message}`;
      return;
    }
  }
}

// ---- Answer ----

const place = (hit) => (hit.section ? `${hit.title} › ${hit.section.split(" > ").at(-1)}` : hit.title);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

function reference(n) {
  return h("a", { className: "ref", href: `#note-${n}`, ariaLabel: `Source ${n}`, onmouseenter: () => $(`note-${n}`)?.classList.add("lit"), onmouseleave: () => $(`note-${n}`)?.classList.remove("lit") }, String(n));
}

function note(hit, index, used) {
  const text = hit.text.replace(/(^|\s)_([^_\n]+)_(?=[\s.,;]|$)/g, "$1$2").replace(/`{1,2}([^`\n]+)`{1,2}/g, "$1").replace(/\*\*/g, "").replace(/\n(?![\n*-]|\d+\.|```)/g, " ");
  const short = text.length > 260 ? `${text.slice(0, 240).replace(/\s\S*$/, "")}…` : null;
  return h("li", { id: `note-${index + 1}`, className: used ? "" : "unused" }, h("div", {},
    hit.url ? h("a", { className: "place", href: hit.url, target: "_blank", rel: "noopener" }, place(hit)) : h("span", { className: "place" }, place(hit)),
    h("p", {}, short ?? text),
    short ? h("details", {}, h("summary", {}, "Whole passage"), h("p", {}, text)) : null));
}

/** Draws how each passage moved from the two searches, through fusion, to the final order. */
function movement(hits, used) {
  const shown = hits.slice(0, 10);
  const columns = [["keywords", "Same words"], ["meaning", "Same meaning"], ["fused", "Joined"], ["reranked", "Reranked"]];
  const depth = 20;
  const x = (c) => 60 + c * 165;
  const y = (rank) => 52 + (Math.min(rank ?? depth + 2, depth + 2) - 1) * 17;
  const chart = svg("svg", { viewBox: "0 0 960 440", role: "img", "aria-label": `The first result was number ${shown[0].ranks.fused} before reranking.` });
  columns.forEach(([, name], c) => {
    chart.append(svg("line", { class: "rail", x1: x(c), x2: x(c), y1: 44, y2: y(depth) }), Object.assign(svg("text", { class: "head", x: x(c), y: 22, "text-anchor": "middle" }), { textContent: name }));
  });
  for (const rank of [1, 5, 10, 15, 20]) chart.append(Object.assign(svg("text", { class: "tick", x: 28, y: y(rank) + 4, "text-anchor": "end" }), { textContent: rank }));
  chart.append(Object.assign(svg("text", { class: "tick", x: x(0) - 14, y: y(null) + 4, "text-anchor": "end" }), { textContent: "lower" }));
  shown.toReversed().forEach((hit) => {
    const points = columns.map(([key], c) => [x(c), y(hit.ranks[key])]);
    const curve = points.slice(1).reduce((d, [px, py], i) => `${d} C ${points[i][0] + 80} ${points[i][1]}, ${px - 80} ${py}, ${px} ${py}`, `M ${points[0]}`);
    const group = svg("g", { class: hit.ranks.reranked === 1 ? "first" : hit.ranks.reranked <= used ? "top" : "" });
    group.append(svg("path", { class: "path", d: curve }), ...points.map(([cx, cy]) => svg("circle", { class: "dot", cx, cy, r: 4 })));
    if (hit.ranks.reranked <= used) {
      const name = place(hit);
      group.append(Object.assign(svg("text", { class: "label", x: x(3) + 16, y: points[3][1] + 4 }), { textContent: name.length > 52 ? `${name.slice(0, 50)}…` : name }));
    }
    chart.append(group);
  });
  return h("div", { className: "moves" }, h("h2", {}, "How the passages were chosen"),
    h("p", {}, shown[0].ranks.fused === 1 ? "The best passage was already first before reranking." : `Reranking moved the best passage from number ${shown[0].ranks.fused} to number 1.`),
    h("div", { className: "chart", tabIndex: 0, role: "region", ariaLabel: "Chart of passage positions" }, chart));
}

const VERDICTS = { supported: "Supported", partly: "Partly", unsupported: "Not supported" };

function showAnswer(question, data, intro) {
  const sources = data.hits.slice(0, data.sourceCount);
  const used = new Set(data.sentences.flatMap((s) => s.sources));
  const checks = h("ul", { className: "checks" });
  const check = h("button", { type: "button", className: "quiet", onclick: async () => {
    check.disabled = true;
    check.textContent = "Checking…";
    try {
      const { verdicts } = await api("/api/judge", { body: { sentences: data.sentences, passages: sources.map((s) => s.id), ...(data.workspace && { workspace: data.workspace }) } });
      checks.replaceChildren(...verdicts.map((v, i) => h("li", { className: v.verdict === "supported" ? "" : "bad" }, h("b", {}, VERDICTS[v.verdict] ?? v.verdict), h("span", {}, data.sentences[i].text, h("br"), v.reason))));
      check.remove();
    } catch (e) {
      check.disabled = false;
      check.textContent = "Check each sentence";
      checks.replaceChildren(h("li", { className: "bad" }, h("b", {}, "Not checked"), e.message));
    }
  } }, "Check each sentence");
  const t = data.timings;
  $("result").replaceChildren(...[
    intro ? h("p", { className: "note" }, intro) : null,
    h("p", { className: "asked" }, question),
    data.answered
      ? h("p", { className: "answer" }, data.sentences.flatMap((s) => [h("span", s.warning ? { className: "flag", title: s.warning } : {}, s.text), ...s.sources.map(reference), " "]))
      : h("p", { className: "answer" }, "These documents do not answer that."),
    ...data.sentences.filter((s) => s.warning).map((s) => h("p", { className: "note" }, `Check this one: “${s.text}” ${s.warning}`)),
    h("div", { className: "actions" }, data.answered ? check : null,
      h("span", {}, `Searched ${data.passages.toLocaleString("en")} passages in ${seconds(t.embed + t.search)}, reranked in ${seconds(t.rerank)}${t.answer > 50 ? `, answered in ${seconds(t.answer)}` : ""}.`)),
    checks,
    data.answered ? h("ol", { className: "notes" }, sources.map((hit, i) => note(hit, i, used.has(i + 1)))) : h("p", { className: "note" }, "No answer was written, because no passage covers the question."),
    data.answered && data.hits.length > 1 ? movement(data.hits, data.sourceCount) : null,
  ].filter(Boolean));
}

async function ask(event) {
  event?.preventDefault();
  const question = $("question").value.trim();
  if (question.length < 3) return $("question").focus();
  if (mine && !documents.length) {
    $("file-status").textContent = "Add a file first, then ask about it.";
    return $("file").focus();
  }
  const result = $("result");
  $("submit").disabled = true;
  result.ariaBusy = "true";
  result.replaceChildren(h("div", { className: "wait" }, h("p", { className: "asked" }, question), h("i"), h("i")));
  try {
    const own = mine ? { workspace: workspace() } : {};
    showAnswer(question, { ...(await api("/api/ask", { body: { question, ...own } })), ...own });
  } catch (e) {
    result.replaceChildren(h("p", { className: "error" }, e.message));
  }
  result.ariaBusy = "false";
  $("submit").disabled = false;
  const top = result.getBoundingClientRect().top;
  if (top > innerHeight * 0.75) result.scrollIntoView({ block: "center" });
}

// ---- Evaluation ----

const METRICS = [["hit1", "Right first", "best passage is number 1"], ["hit5", "Right in five", "one of the first five"], ["mrr10", "MRR@10", "how high it is"], ["ndcg10", "nDCG@10", "order of the top ten"]];

function showEvaluation(e) {
  const best = Object.fromEntries(METRICS.map(([key]) => [key, Math.max(...e.systems.map((s) => s.metrics[key]))]));
  $("scores").replaceChildren(h("table", {},
    h("caption", {}, `${e.questions} questions, ${e.passages.toLocaleString("en")} passages, run on ${new Date(e.at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}`),
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Search"), METRICS.map(([, name, hint]) => h("th", { scope: "col" }, name, h("small", {}, hint))))),
    h("tbody", {}, e.systems.map((s) => h("tr", {}, h("th", { scope: "row" }, s.name), METRICS.map(([key, name]) => {
      const value = s.metrics[key];
      const text = key.startsWith("hit") ? `${Math.round(value * 100)}%` : value.toFixed(2);
      return h("td", { "data-label": name }, h("div", { className: `bar${value === best[key] ? " best" : ""}` }, h("progress", { max: 1, value, ariaLabel: `${name}: ${text}` }), text));
    }))))));
  $("details").replaceChildren(h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Question"), e.systems.map((s) => h("th", { scope: "col" }, s.name)))),
    h("tbody", {}, e.details.map((d) => h("tr", {}, h("td", {}, d.q), d.places.map((p) => h("td", { className: p === 1 ? "best" : "" }, p ?? "Not in 20")))))));
  $("per-question").hidden = false;
}

// ---- Start ----

$("form").addEventListener("submit", ask);
$("question").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) ask(e); });
$("use-shared").addEventListener("click", () => choose(false));
$("use-mine").addEventListener("click", () => choose(true));
$("file").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
for (const type of ["dragover", "dragleave", "drop"]) $("drop").addEventListener(type, (e) => { e.preventDefault(); $("drop").classList.toggle("over", type === "dragover"); if (type === "drop") addFiles([...e.dataTransfer.files]); });
$("try").append(...EXAMPLES.map((text) => h("button", { type: "button", onclick: () => { $("question").value = text; ask(); } }, text)));

// A saved answer shows what the page does before the visitor asks anything.
fetch("/data/example.json").then((r) => r.json()).then((e) => { if (!$("result").childElementCount) showAnswer(e.question, e, "A saved example. Ask your own question above."); }).catch(() => {});
fetch("/data/evaluation.json").then((r) => r.json()).then(showEvaluation).catch(() => {}).then(() => api("/api/evaluation")).then((d) => d.evaluation && showEvaluation(d.evaluation)).catch(() => {});
