/** Ranking maths and retrieval metrics. Pure functions, so they are easy to test. */

/** Reciprocal rank fusion: adds 1 / (k + rank) from each list. Scores never need to be on the same scale. */
export function fuse(lists: number[][], k = 60): { id: number; score: number }[] {
  const scores = new Map<number, number>();
  for (const list of lists) list.forEach((id, index) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1)));
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score || a.id - b.id);
}

/** Scales a vector to length 1, so a dot product is the cosine similarity. */
export function normalize(vector: ArrayLike<number>): Float32Array {
  const out = Float32Array.from(vector);
  let sum = 0;
  for (const value of out) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  for (let i = 0; i < out.length; i++) out[i]! /= length;
  return out;
}

/** Best matches for a unit query among unit rows stored one after another in a single array. */
export function nearest(matrix: Float32Array, ids: number[], query: Float32Array, count: number) {
  const size = query.length;
  return ids
    .map((id, row) => {
      let score = 0;
      for (let i = 0, at = row * size; i < size; i++) score += matrix[at + i]! * query[i]!;
      return { id, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, count);
}

const STOP = new Set(
  "a an and any are as at be but by can do does for from get go has have how i if in into is it its me my need not of on one or should so that the their then there this to too up use want was what when where which who why will with would you your".split(" "),
);

/** Builds a full-text query that matches any useful word. Quoting keeps user input from being read as syntax. */
export function keywordQuery(question: string): string {
  const words = question.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const useful = words.filter((w) => w.length > 1 && !STOP.has(w));
  return [...new Set(useful.length ? useful : words)].slice(0, 32).map((w) => `"${w}"`).join(" OR ");
}

export interface Metrics {
  /** Share of questions whose first result is relevant. */
  hit1: number;
  /** Share of questions with a relevant passage in the first five. */
  hit5: number;
  /** Mean of 1 / rank of the first relevant passage in the first ten. */
  mrr10: number;
  /** Rewards putting every relevant passage near the top of the first ten. */
  ndcg10: number;
}

export function measure(runs: { ranked: number[]; relevant: Set<number> }[]): Metrics {
  const total: Metrics = { hit1: 0, hit5: 0, mrr10: 0, ndcg10: 0 };
  for (const { ranked, relevant } of runs) {
    const first = ranked.findIndex((id) => relevant.has(id));
    if (first === 0) total.hit1++;
    if (first >= 0 && first < 5) total.hit5++;
    if (first >= 0 && first < 10) total.mrr10 += 1 / (first + 1);
    let gain = 0;
    let ideal = 0;
    for (let i = 0; i < 10; i++) {
      const discount = 1 / Math.log2(i + 2);
      if (ranked[i] !== undefined && relevant.has(ranked[i]!)) gain += discount;
      if (i < relevant.size) ideal += discount;
    }
    total.ndcg10 += ideal ? gain / ideal : 0;
  }
  const n = runs.length || 1;
  return { hit1: total.hit1 / n, hit5: total.hit5 / n, mrr10: total.mrr10 / n, ndcg10: total.ndcg10 / n };
}

export interface GoldQuestion {
  q: string;
  evidence: string[];
  /** When set, the title or section must also contain one of these. Used where the evidence is a common word. */
  sections?: string[];
}

const plain = (text: string) => text.toLowerCase().replace(/[`*_]/g, "").replace(/\s+/g, " ");

export function isRelevant(gold: GoldQuestion, passage: { title: string; section: string; text: string }): boolean {
  const text = plain(passage.text);
  if (!gold.evidence.some((e) => text.includes(plain(e)))) return false;
  if (!gold.sections) return true;
  const place = plain(`${passage.title} > ${passage.section}`);
  return gold.sections.some((s) => place.includes(plain(s)));
}
