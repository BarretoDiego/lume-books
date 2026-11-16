import test from "node:test";
import assert from "node:assert/strict";
import { workStatusPercentage } from "./edition-progress.mjs";
import { applyNativeStatus } from "./xteink.mjs";
import { StateStore } from "./state.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const part = (start, end) => ({
  quality: {
    conversionKind: "pdf-to-epub",
    totalParts: 3,
    pageStart: start,
    pageEnd: end,
    sourcePages: 250,
  },
  sourceCoverage: "complete",
});
test("source-page intervals map each EPUB part to the work position without completing the whole book early", () => {
  assert.equal(workStatusPercentage(part(1, 84), 1), 84 / 250);
  assert.equal(workStatusPercentage(part(85, 168), 0), 84 / 250);
  assert.equal(workStatusPercentage(part(85, 168), 0.5), 126 / 250);
  assert.equal(workStatusPercentage(part(169, 250), 1), 1);
  assert.equal(workStatusPercentage({}, 1), 1);
  assert.equal(
    workStatusPercentage(
      {
        quality: { conversionKind: "pdf-to-epub", totalParts: 1 },
        sourceCoverage: "complete",
      },
      1,
    ),
    1,
  );
  assert.ok(
    workStatusPercentage(
      {
        quality: { conversionKind: "zip-ocr-transcription" },
        coverage: "selection",
      },
      1,
    ) < 1,
  );
  assert.ok(
    workStatusPercentage({ ...part(169, 250), sourceCoverage: "chapters" }, 1) <
      1,
  );
  assert.ok(
    workStatusPercentage(
      {
        ...part(169, 250),
        quality: { ...part(169, 250).quality, pageStart: 0 },
      },
      1,
    ) < 1,
  );
});
test("native sync completing an early part stays reading and completing the final part becomes read", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "edition-progress-"));
  try {
    const store = new StateStore(path.join(temp, "state.json"));
    await applyNativeStatus(
      store,
      "book",
      workStatusPercentage(part(1, 84), 1),
      "Notas preservadas",
    );
    assert.equal((await store.read()).books.book.status, "reading");
    await applyNativeStatus(
      store,
      "book",
      workStatusPercentage(part(169, 250), 1),
    );
    const saved = (await store.read()).books.book;
    assert.equal(saved.status, "read");
    assert.equal(saved.notes, "Notas preservadas");
  } finally {
    await rm(temp, { recursive: true });
  }
});
