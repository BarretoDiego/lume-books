import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { openLibraryRecord, text } from "../server/bibliography.mjs";
const jobs = JSON.parse(await readFile("data/metadata-extra-jobs.json")),
  index = JSON.parse(await readFile("data/metadata.json")).books;
for (const j of [...jobs])
  if (!j.openstax && j.url.includes("/works/")) {
    const m = index[j.id];
    if (
      !m.editions.some(
        (e) =>
          e.scope === "reference" &&
          e.pageCount &&
          e.publisher &&
          (e.isbn13?.length || e.isbn10?.length),
      )
    )
      jobs.push({
        ...j,
        url: j.url.replace(".json", "/editions.json?limit=12"),
        editions: true,
      });
  }
const folder = "data/metadata-cache";
let records = [];
try {
  records = JSON.parse(await readFile("data/metadata-extra-records.json"));
} catch {}
const persist = async () => {
  records = [...new Map(records.map((r) => [r.id + "|" + r.url, r])).values()];
  await writeFile("data/metadata-extra-records.json", JSON.stringify(records));
};
const uniqueJobs = [
  ...new Map(jobs.map((j) => [j.id + "|" + j.url, j])).values(),
];
let done = 0;
let cursor = 0;
const at = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function one(j) {
  const key = createHash("sha256").update(j.url).digest("hex");
  const p = folder + "/" + key + ".json";
  let prior;
  try {
    prior = JSON.parse(await readFile(p));
  } catch {}
  if (prior?.status === 200 && prior.bodyFile) {
    records.push({ ...prior, ...j });
    return;
  }
  const host = new URL(j.url).hostname,
    now = Date.now(),
    t = Math.max(now, at.get(host) || 0);
  at.set(host, t + (host.includes("openlibrary") ? 1100 : 500));
  if (t > now) await sleep(t - now);
  let result = { ...j, key, checkedAt: new Date().toISOString() };
  try {
    const r = await fetch(j.url, {
      headers: {
        "User-Agent":
          "BibliotecaMetadata/1.0 (personal catalog; github.com/BarretoDiego)",
      },
      signal: AbortSignal.timeout(18000),
    });
    result = {
      ...result,
      status: r.status,
      finalUrl: r.url,
      contentType: r.headers.get("content-type"),
    };
    const body = await r.text();
    if (body.length < 4000000) {
      result.bodyFile = key + ".body";
      await writeFile(folder + "/" + result.bodyFile, body);
    }
  } catch (e) {
    result.error = e.message;
  }
  await writeFile(p, JSON.stringify(result));
  records.push(result);
}
await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (cursor < uniqueJobs.length) {
      await one(uniqueJobs[cursor++]);
      done++;
      if (done % 20 === 0) {
        await persist();
        console.log(JSON.stringify({ done, total: uniqueJobs.length }));
      }
    }
  }),
);
await persist();
console.log(JSON.stringify({ done, total: uniqueJobs.length, complete: true }));
