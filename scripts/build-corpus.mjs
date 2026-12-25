// Turns Kubernetes documentation pages into public/data/corpus.json.
// Usage: git clone --depth 1 https://github.com/kubernetes/website, then
//        node scripts/build-corpus.mjs ../website
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { chunkMarkdown } from "../src/chunk.ts";

const root = process.argv[2];
if (!root) throw new Error("Give the path of a kubernetes/website checkout.");

const pages = `
workloads/pods/pod-lifecycle workloads/pods/probes workloads/pods/init-containers workloads/pods/sidecar-containers
workloads/pods/disruptions workloads/pods/pod-qos workloads/controllers/deployment workloads/controllers/replicaset
workloads/controllers/statefulset workloads/controllers/daemonset workloads/controllers/job workloads/controllers/cron-jobs
workloads/controllers/ttlafterfinished workloads/autoscaling/horizontal-pod-autoscale services-networking/service
services-networking/ingress services-networking/network-policies services-networking/dns-pod-service configuration/configmap
configuration/secret configuration/manage-resources-containers storage/persistent-volumes storage/volumes storage/storage-classes
scheduling-eviction/assign-pod-node scheduling-eviction/taint-and-toleration scheduling-eviction/node-pressure-eviction
scheduling-eviction/pod-priority-preemption containers/images policy/resource-quotas policy/limit-range
architecture/garbage-collection architecture/nodes security/rbac-good-practices security/pod-security-standards
overview/working-with-objects/finalizers`.trim().split(/\s+/);

/** Removes the site generator's own tags and keeps the words a reader sees. */
function clean(markdown) {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\{<\s*glossary_tooltip[^>]*?\btext="([^"]*)"[^>]*>\}\}/g, "$1")
    .replace(/\{\{<\s*glossary_tooltip[^>]*?\bterm_id="([^"]*)"[^>]*>\}\}/g, (_, id) => id.replaceAll("-", " "))
    .replace(/\{\{<\s*feature-state[^>]*?\bstate="([^"]*)"[^>]*>\}\}/g, "Feature state: $1.")
    .replace(/\{\{[<%][\s\S]*?[%>]\}\}/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/<\/?(?:br|p|div|span|table|thead|tbody|tr|td|th|caption|strong|em|code|ul|ol|li|a|sup|details|summary)\b[^>]*>/gi, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

const passages = pages.flatMap((page) => {
  const source = readFileSync(join(root, "content/en/docs/concepts", `${page}.md`), "utf8");
  const [, front, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source);
  const title = /^title:\s*"?(.+?)"?\s*$/m.exec(front)[1];
  const text = clean(body).replace(/^##\s+(?:%?\s*heading|What's next)[\s\S]*$/im, "");
  return chunkMarkdown(text, { title, url: `https://kubernetes.io/docs/concepts/${page}/` });
}).filter((p) => p.text.split(/\s+/).length >= 8);

const commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
mkdirSync("public/data", { recursive: true });
writeFileSync("public/data/corpus.json", JSON.stringify({
  name: "Kubernetes concepts",
  source: `https://github.com/kubernetes/website/tree/${commit}`,
  license: "CC BY 4.0, The Kubernetes Authors. Text was split into passages and site tags were removed.",
  version: commit.slice(0, 12),
  pages: pages.length,
  passages,
}));
console.log(`${pages.length} pages, ${passages.length} passages`);
