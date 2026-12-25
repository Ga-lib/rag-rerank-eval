/** Splits Markdown into passages that keep their heading, so each one makes sense alone. */

export interface Passage {
  /** Page or file name. */
  title: string;
  /** Headings above the text, for example "Container probes > Types of probe". */
  section: string;
  text: string;
  url: string;
}

export interface ChunkOptions {
  title: string;
  url?: string;
  /** A passage stops growing near this many words. The reranker reads at most 512 tokens. */
  maxWords?: number;
}

const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The same rule Hugo and GitHub use, so links land on the right heading. */
export const slug = (heading: string) =>
  heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s+/g, "-");

/** Cuts one long block at sentence ends, or at a word when a sentence is itself too long. */
function splitLong(block: string, maxWords: number): string[] {
  if (countWords(block) <= maxWords) return [block];
  const parts: string[] = [];
  let current: string[] = [];
  for (const sentence of block.split(/(?<=[.!?।])\s+|\n/)) {
    for (let words = sentence.split(/\s+/).filter(Boolean); words.length; words = words.slice(maxWords)) {
      const piece = words.slice(0, maxWords);
      if (current.length + piece.length > maxWords) {
        parts.push(current.join(" "));
        current = [];
      }
      current.push(...piece);
    }
  }
  if (current.length) parts.push(current.join(" "));
  return parts;
}

export function chunkMarkdown(markdown: string, { title, url = "", maxWords = 190 }: ChunkOptions): Passage[] {
  const passages: Passage[] = [];
  const headings: { level: number; text: string; id: string }[] = [];
  let blocks: string[] = [];

  const flush = () => {
    const section = headings.map((h) => h.text).join(" > ");
    const id = headings.at(-1)?.id;
    const link = url && id ? `${url}#${id}` : url;
    let current: string[] = [];
    let size = 0;
    const push = () => {
      const text = current.join("\n\n").trim();
      if (text) passages.push({ title, section, text, url: link });
      current = [];
      size = 0;
    };
    for (const block of blocks.flatMap((b) => splitLong(b, maxWords))) {
      const words = countWords(block);
      if (size && size + words > maxWords) push();
      current.push(block);
      size += words;
    }
    // A leftover of a few words is not worth its own search result.
    const previous = passages.at(-1);
    if (size && size < 15 && previous?.section === section && previous.title === title) {
      previous.text += `\n\n${current.join("\n\n")}`;
    } else push();
    blocks = [];
  };

  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length) blocks.push(paragraph.join("\n"));
    paragraph = [];
  };
  let fence = "";
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || mark === fence)) {
      fence = fence ? "" : mark;
      paragraph.push(line);
      continue;
    }
    const heading = fence ? null : /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      endParagraph();
      flush();
      const level = heading[1]!.length;
      const custom = /\s*\{#([\w-]+)[^}]*\}\s*$/.exec(heading[2]!);
      const text = heading[2]!.replace(/\s*\{[^}]*\}\s*$/, "").replace(/[`*]/g, "");
      while (headings.length && headings.at(-1)!.level >= level) headings.pop();
      headings.push({ level, text, id: custom?.[1] ?? slug(text) });
    } else if (!fence && !line.trim()) endParagraph();
    else paragraph.push(line);
  }
  endParagraph();
  flush();
  return passages;
}
