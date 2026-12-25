/**
 * One Durable Object holds one library: the shared Kubernetes pages, or one visitor's own files.
 * Its SQLite database keeps the passages, a full-text index and the vectors, so a search needs no other service.
 */
import { DurableObject } from "cloudflare:workers";
import { chunkMarkdown, type Passage } from "./chunk.ts";
import { crossEncode, embed, pick, MODELS } from "./models.ts";
import { fuse, isRelevant, keywordQuery, measure, nearest, normalize, type GoldQuestion, type Metrics } from "./score.ts";
import { judgeAnswer, writeAnswer, type Sentence, type Verdict } from "./answer.ts";
import gold from "../public/data/questions.json";

export const SHARED = "kubernetes";
const CANDIDATES = 30;
const RERANKED = 20;
const PASSAGES_IN_PROMPT = 5;
const QUESTIONS_PER_CALL = 9;
const DAY = 24 * 60 * 60 * 1000;
export const LIMITS = { documents: 5, characters: 200_000, answersPerDay: 60, evaluationGapMs: 7 * DAY };

export interface Hit extends Passage {
  id: number;
  /** 1-based place in each list, or null when the passage was not in it. */
  ranks: { meaning: number | null; keywords: number | null; fused: number | null; reranked: number };
}

export interface SearchResult {
  hits: Hit[];
  /** How many of the first hits the reranker chose as useful. The answer is written from these. */
  sourceCount: number;
  timings: { embed: number; search: number; rerank: number };
  passages: number;
}

export interface Evaluation {
  at: string;
  questions: number;
  passages: number;
  systems: { name: string; metrics: Metrics }[];
  /** Place of the first relevant passage for each question, per system. Null when it is not in the first 20. */
  details: { q: string; places: (number | null)[] }[];
}

export class UserError extends Error {}

/** Moves the picked rows to the front and keeps the order of the rest. */
const reorder = <T>(rows: T[], picked: number[]): T[] => [...picked.map((i) => rows[i]!), ...rows.filter((_, i) => !picked.includes(i))];

const forModel = (p: Passage) => `${p.title}${p.section ? ` > ${p.section}` : ""}\n${p.text}`;

export class Library extends DurableObject<Env> {
  private matrix: { ids: number[]; values: Float32Array } | null = null;
  private seeding: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS passages (id INTEGER PRIMARY KEY, document TEXT NOT NULL, title TEXT NOT NULL,
        section TEXT NOT NULL, text TEXT NOT NULL, url TEXT NOT NULL, vector BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS by_document ON passages (document);
      CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5 (heading, text, tokenize = 'porter unicode61');
      CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  // ---- What the API calls ----

  async ask(question: string) {
    const found = await this.search(question);
    const started = Date.now();
    const sources = found.hits.slice(0, found.sourceCount);
    const answer = sources.length ? await writeAnswer(this.env.AI, question, sources) : { answered: false, sentences: [] };
    return { ...answer, ...found, timings: { ...found.timings, answer: Date.now() - started } };
  }

  async judge(sentences: Sentence[], passageIds: number[]): Promise<{ verdict: Verdict; reason: string }[]> {
    await this.ready();
    return judgeAnswer(this.env.AI, sentences, this.load(passageIds));
  }

  async addDocument(name: string, text: string) {
    const documents = this.documents();
    if (documents.length >= LIMITS.documents && !documents.some((d) => d.name === name)) {
      throw new UserError(`You can keep ${LIMITS.documents} files. Remove one first.`);
    }
    const passages = chunkMarkdown(text, { title: name });
    if (!passages.length) throw new UserError("This file has no text to read.");
    const vectors = await this.embedAll(passages);
    this.removeRows(name);
    this.insert(name, passages, vectors);
    await this.ctx.storage.setAlarm(Date.now() + DAY);
    return this.documents();
  }

  removeDocument(name: string) {
    this.removeRows(name);
    return this.documents();
  }

  documents(): { name: string; passages: number }[] {
    return this.ctx.storage.sql
      .exec<{ name: string; passages: number }>("SELECT document AS name, COUNT(*) AS passages FROM passages GROUP BY document ORDER BY name")
      .toArray();
  }

  /** Visitors' files are deleted a day after the last upload. */
  override alarm() {
    this.ctx.storage.sql.exec("DELETE FROM passages; DELETE FROM words;");
    this.matrix = null;
  }

  /**
   * Compares five ways to search on the same questions. The free plan allows 50 model calls per request,
   * so each call handles a few questions and saves its place. Call again until `evaluation` is returned.
   * A run uses about a seventh of the free daily allowance, so the result is kept for a week.
   */
  async evaluate(): Promise<{ done: number; total: number; evaluation: Evaluation | null }> {
    await this.ready(); // First, because loading a new version also clears old results.
    const questions: GoldQuestion[] = gold.answerable;
    const total = questions.length;
    const last = this.evaluation();
    if (last && Date.now() - Date.parse(last.at) < LIMITS.evaluationGapMs) return { done: total, total, evaluation: last };

    const progress = JSON.parse(this.read("progress") ?? "[]") as { relevant: number[]; lists: number[][] }[];
    const batch = questions.slice(progress.length, progress.length + QUESTIONS_PER_CALL);
    const all = this.load(this.vectors().ids);
    const vectors = await embed(this.env.AI, batch.map((g) => g.q));
    const results = await Promise.all(
      batch.map(async (g, i) => {
        const { meaning, keywords, fused } = this.retrieve(g.q, normalize(vectors[i]!));
        const rows = this.load(fused.slice(0, RERANKED).map((c) => c.id));
        const texts = rows.map(forModel);
        const [scores, picked] = await Promise.all([crossEncode(this.env.AI, g.q, texts), pick(this.env.AI, g.q, texts)]);
        const encoded = rows.map((r, n) => ({ id: r.id, score: scores[n]! })).sort((x, y) => y.score - x.score);
        return {
          relevant: all.filter((p) => isRelevant(g, p)).map((p) => p.id),
          lists: [keywords, meaning, fused, encoded, reorder(rows, picked)].map((list) => list.slice(0, 20).map((x) => x.id)),
        };
      }),
    );
    progress.push(...results);
    if (progress.length < total) {
      this.note("progress", JSON.stringify(progress));
      return { done: progress.length, total, evaluation: null };
    }

    const names = ["Same words (BM25)", "Same meaning (embeddings)", "Both, joined", "Joined, cross-encoder rerank", "Joined, language model rerank"];
    const runs = progress.map((p) => ({ relevant: new Set(p.relevant), lists: p.lists }));
    const evaluation: Evaluation = {
      at: new Date().toISOString(),
      questions: total,
      passages: all.length,
      systems: names.map((name, n) => ({ name, metrics: measure(runs.map((r) => ({ ranked: r.lists[n]!, relevant: r.relevant }))) })),
      details: runs.map((r, i) => ({ q: questions[i]!.q, places: r.lists.map((ids) => ids.findIndex((id) => r.relevant.has(id)) + 1 || null) })),
    };
    this.note("evaluation", JSON.stringify(evaluation));
    this.ctx.storage.sql.exec("DELETE FROM notes WHERE key = 'progress'");
    return { done: total, total, evaluation };
  }

  evaluation(): Evaluation | null {
    const saved = this.read("evaluation");
    return saved ? (JSON.parse(saved) as Evaluation) : null;
  }

  /** Counts written answers across all visitors, so one busy day cannot use the whole free allowance. */
  spendAnswer(): boolean {
    const today = new Date().toISOString().slice(0, 10);
    const [day, used] = (this.read("answers") ?? "").split(" ");
    const count = day === today ? Number(used) : 0;
    if (count >= LIMITS.answersPerDay) return false;
    this.note("answers", `${today} ${count + 1}`);
    return true;
  }

  // ---- Inside the library ----

  private async search(question: string): Promise<SearchResult> {
    await this.ready();
    const started = Date.now();
    const [vector] = await embed(this.env.AI, [question]);
    const embedded = Date.now();
    const { meaning, keywords, fused } = this.retrieve(question, normalize(vector!));
    const rows = this.load(fused.slice(0, RERANKED).map((c) => c.id));
    const searched = Date.now();
    const picked = rows.length ? await pick(this.env.AI, question, rows.map(forModel)) : [];
    const place = (list: { id: number }[], id: number) => list.findIndex((x) => x.id === id) + 1 || null;
    return {
      hits: reorder(rows, picked).map((row, i) => ({
        ...row,
        ranks: { meaning: place(meaning, row.id), keywords: place(keywords, row.id), fused: place(fused, row.id), reranked: i + 1 },
      })),
      sourceCount: Math.min(picked.length, PASSAGES_IN_PROMPT),
      timings: { embed: embedded - started, search: searched - embedded, rerank: Date.now() - searched },
      passages: this.count(),
    };
  }

  private retrieve(question: string, query: Float32Array) {
    const { ids, values } = this.vectors();
    const meaning = nearest(values, ids, query, CANDIDATES);
    const match = keywordQuery(question);
    const keywords = match
      ? this.ctx.storage.sql.exec<{ id: number }>("SELECT rowid AS id FROM words WHERE words MATCH ? ORDER BY bm25(words, 2.0, 1.0) LIMIT ?", match, CANDIDATES).toArray()
      : [];
    return { meaning, keywords, fused: fuse([meaning.map((m) => m.id), keywords.map((k) => k.id)]) };
  }

  /** The shared library loads its pages the first time it is used, or when a new version is deployed. */
  private async ready() {
    if (this.ctx.id.name !== SHARED) {
      if (!this.count()) throw new UserError("Add a file first, then ask about it.");
      return;
    }
    this.seeding ??= this.seed().catch((error: unknown) => {
      this.seeding = null;
      throw error;
    });
    await this.seeding;
  }

  private async seed() {
    const response = await this.env.ASSETS.fetch("https://assets.local/data/corpus.json");
    if (!response.ok) throw new Error("The document library is missing from this deployment.");
    const corpus = (await response.json()) as { version: string; passages: Passage[] };
    const version = `${corpus.version}/${corpus.passages.length}/${Object.values(MODELS).join("/")}`;
    if (this.read("version") === version) return;
    const vectors = await this.embedAll(corpus.passages);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM passages; DELETE FROM words; DELETE FROM notes WHERE key IN ('evaluation', 'progress');");
      this.insert(SHARED, corpus.passages, vectors);
      this.note("version", version);
    });
  }

  private async embedAll(passages: Passage[]): Promise<Float32Array[]> {
    const batches: Passage[][] = [];
    for (let i = 0; i < passages.length; i += 40) batches.push(passages.slice(i, i + 40));
    const out: Float32Array[] = [];
    for (let i = 0; i < batches.length; i += 4) {
      const group = await Promise.all(batches.slice(i, i + 4).map((batch) => embed(this.env.AI, batch.map(forModel))));
      out.push(...group.flat().map(normalize));
    }
    return out;
  }

  private insert(document: string, passages: Passage[], vectors: Float32Array[]) {
    passages.forEach((p, i) => {
      const { id } = this.ctx.storage.sql
        .exec<{ id: number }>("INSERT INTO passages (document, title, section, text, url, vector) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
          document, p.title, p.section, p.text, p.url, vectors[i]!.buffer as ArrayBuffer)
        .one();
      this.ctx.storage.sql.exec("INSERT INTO words (rowid, heading, text) VALUES (?, ?, ?)", id, `${p.title} ${p.section}`, p.text);
    });
    this.matrix = null;
  }

  private removeRows(document: string) {
    this.ctx.storage.sql.exec("DELETE FROM words WHERE rowid IN (SELECT id FROM passages WHERE document = ?)", document);
    this.ctx.storage.sql.exec("DELETE FROM passages WHERE document = ?", document);
    this.matrix = null;
  }

  private vectors() {
    if (!this.matrix) {
      const rows = this.ctx.storage.sql.exec<{ id: number; vector: ArrayBuffer }>("SELECT id, vector FROM passages ORDER BY id").toArray();
      const size = rows[0] ? rows[0].vector.byteLength / 4 : 0;
      const values = new Float32Array(rows.length * size);
      rows.forEach((row, i) => values.set(new Float32Array(row.vector), i * size));
      this.matrix = { ids: rows.map((r) => r.id), values };
    }
    return this.matrix;
  }

  /** Reads passages and keeps the order of the ids. */
  private load(ids: number[]): (Passage & { id: number })[] {
    const rows = this.ctx.storage.sql
      .exec<{ id: number; title: string; section: string; text: string; url: string }>(
        "SELECT id, title, section, text, url FROM passages WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(ids))
      .toArray();
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  private count = () => this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM passages").one().n;
  private read = (key: string) => this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM notes WHERE key = ?", key).toArray()[0]?.value;
  private note = (key: string, value: string) => void this.ctx.storage.sql.exec("INSERT OR REPLACE INTO notes (key, value) VALUES (?, ?)", key, value);
}
