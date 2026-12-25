import { Hono } from "hono";
import { z } from "zod";
import { Library, LIMITS, SHARED } from "./library.ts";

export { Library };

const app = new Hono<{ Bindings: Env }>();

/** The visitor's own library is named by a random ID that only their browser knows. */
const workspace = z.uuid();
const question = z.string().trim().min(3, "Type a longer question.").max(400, "Keep the question under 400 characters.");

const library = (env: Env, id: string | undefined) => env.LIBRARY.get(env.LIBRARY.idFromName(id ? `visitor:${workspace.parse(id)}` : SHARED));

app.use("/api/*", async (c, next) => {
  if (Number(c.req.header("content-length") ?? 0) > LIMITS.characters * 4) return c.json({ error: "This request is too large." }, 413);
  const visitor = c.req.header("cf-connecting-ip") ?? "local";
  if (c.req.method !== "GET" && !(await c.env.LIMITER.limit({ key: visitor })).success) {
    return c.json({ error: "Too many requests. Wait a minute and try again." }, 429);
  }
  await next();
  c.header("cache-control", "no-store");
});

app.get("/api/health", (c) => c.json({ ok: true }));

app.post("/api/ask", async (c) => {
  const body = z.object({ question, workspace: workspace.optional() }).parse(await c.req.json());
  if (!(await library(c.env, undefined).spendAnswer())) {
    return c.json({ error: "Today's free answers are used up. They return at 00:00 UTC (6 am in Dhaka). The saved example and the evaluation still work." }, 429);
  }
  return c.json(await library(c.env, body.workspace).ask(body.question));
});

app.post("/api/judge", async (c) => {
  const body = z.object({
    workspace: workspace.optional(),
    passages: z.array(z.int()).min(1).max(5),
    sentences: z.array(z.object({ text: z.string().max(1000), sources: z.array(z.int().min(1).max(5)).max(5) })).min(1).max(6),
  }).parse(await c.req.json());
  return c.json({ verdicts: await library(c.env, body.workspace).judge(body.sentences, body.passages) });
});

app.get("/api/evaluation", async (c) => c.json({ evaluation: await library(c.env, undefined).evaluation() }));
app.post("/api/evaluation", async (c) => c.json({ evaluation: await library(c.env, undefined).evaluate() }));

app.get("/api/documents/:workspace", async (c) => c.json({ documents: await library(c.env, c.req.param("workspace")).documents() }));
app.post("/api/documents/:workspace", async (c) => {
  const body = z.object({
    name: z.string().trim().min(1).max(120),
    text: z.string().trim().min(20, "This file has no text to read.").max(LIMITS.characters, "Keep each file under 200,000 characters."),
  }).parse(await c.req.json());
  return c.json({ documents: await library(c.env, c.req.param("workspace")).addDocument(body.name, body.text) });
});
app.delete("/api/documents/:workspace/:name", async (c) =>
  c.json({ documents: await library(c.env, c.req.param("workspace")).removeDocument(c.req.param("name")) }));

app.all("/api/*", (c) => c.json({ error: "There is no such address." }, 404));

app.onError((error, c) => {
  if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message ?? "Check the request." }, 400);
  if (error instanceof SyntaxError) return c.json({ error: "Send the request as JSON." }, 400);
  // Errors from a Durable Object arrive as plain errors, sometimes with their old name in front.
  const message = error.message.replace(/^\w*Error: /, "");
  if (/^(Add a file|You can keep|This file has)/.test(message)) return c.json({ error: message }, 400);
  if (/^(Today's free model|The (?:embedding |language )?model)/.test(message)) return c.json({ error: message }, 503);
  console.error(error);
  return c.json({ error: "Something went wrong. Please try again." }, 500);
});

export default app;
