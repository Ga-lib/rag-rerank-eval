# Footnote

[![Footnote checks](https://github.com/Ga-lib/rag-rerank-eval/actions/workflows/checks.yml/badge.svg)](https://github.com/Ga-lib/rag-rerank-eval/actions/workflows/checks.yml)

A RAG system that answers questions from documents and shows a source for every sentence. It has vector embeddings, hybrid retrieval, reranking and an evaluation that proves which parts help.

**Live:** <https://footnote.xahangalib19.workers.dev> (no sign-up, and you can add your own text, Markdown or PDF files)

![A question, its answer with numbered sources, and the passages below](docs/screenshot.png)

## Does reranking help?

I wrote 42 questions in a user's words and tied each one to the exact sentence that answers it. The library is 36 pages of the Kubernetes documentation, split into 1,045 passages.

| Search | Right first | Right in five | MRR@10 | nDCG@10 |
| --- | --- | --- | --- | --- |
| Same words (BM25) | 33% | 52% | 0.41 | 0.39 |
| Same meaning (BGE-M3 embeddings) | 50% | 79% | 0.62 | 0.59 |
| Both, joined | 45% | 83% | 0.60 | 0.59 |
| Joined, cross-encoder rerank | 45% | 74% | 0.59 | 0.58 |
| **Joined, language model rerank** | **71%** | **88%** | **0.80** | **0.77** |

The first version used the common choice, a cross-encoder (BGE reranker base). The evaluation showed that it made results slightly worse, so I tested other options. Asking a language model to pick from the same 20 passages worked much better, and the gain was there on both halves of the question set.

In a check of 10 covered questions and 5 that the documents do not cover, the live site answered 8 of the 10, declined all 5, and a second model found all 21 sentences supported by their sources. These are small samples, so treat them as a guide and not as proof.

Questions and evidence are in [`public/data/questions.json`](public/data/questions.json). [Live evaluation](.github/workflows/live.yml) repeats the test against the live site every week.

## How it works

```mermaid
flowchart LR
  Q[Question] --> E[Embeddings: BGE-M3]
  Q --> K[Full-text index: BM25]
  E -->|30| F[Rank fusion]
  K -->|30| F
  F -->|top 20| R[Language model picks and orders]
  R -->|up to 5| A[Answer with sources]
  R -.->|none| N[No answer]
  A --> C[Source and figure check]
```

- **One Durable Object per library.** Its SQLite database holds the passages, an FTS5 index and the vectors. A search over 1,045 passages takes a few milliseconds and needs no separate vector database. Above about 20,000 passages I would move the vectors to Vectorize.
- **Passages keep their headings**, so "How finalizers work" is still findable when the text below it only says "it".
- **Answers are structured.** The model returns sentences with passage numbers. Code removes numbers that do not exist and flags any figure that the cited passage does not contain.
- **Two model families.** Gemma 4 writes and GPT-OSS checks, so the checker does not share the writer's blind spots. If one fails or replies with broken JSON, the other gets a try.

| File | Purpose |
| --- | --- |
| `src/chunk.ts` | Splits Markdown into passages |
| `src/score.ts` | Rank fusion, vector search and the metrics |
| `src/library.ts` | The Durable Object: storage, search and evaluation |
| `src/answer.ts` | Writes and checks answers |
| `src/models.ts` | All model calls |
| `public/` | Interface in plain HTML, CSS and JavaScript |

## Your own files

Files go into a private library named by a random ID that only your browser knows. It holds up to five files and is deleted a day after the last upload. PDF text is read in your browser, so the PDF itself is never uploaded. Scanned PDFs without text do not work.

## Run it

```bash
npm install
npm test           # uses stand-in models, so it is free and works offline
npm run dev        # needs a free Cloudflare account for the models
npm run deploy
```

Everything runs on the free Cloudflare Workers plan. The site writes at most 60 answers per day, so it cannot use up the free model allowance.

## Limits

- The reranker sees 20 passages. For 3 of the 42 questions the right passage was not among them, so no reranker could find it.
- The figure check compares numbers only. It does not catch a wrong word.
- The questions were written by one person, for one set of documents.

## Credits

The sample library comes from the [Kubernetes documentation](https://github.com/kubernetes/website) by The Kubernetes Authors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Text was split into passages and site tags were removed. Code: [MIT](LICENSE).
