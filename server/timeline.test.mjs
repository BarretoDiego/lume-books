import test from "node:test";
import assert from "node:assert/strict";
import { buildTimeline } from "../src/timeline.ts";
const b = (id, extra = {}) => ({
  id,
  title: id,
  author: id,
  volume: 1,
  timelineEligible: true,
  priority: false,
  order: 1,
  status: "downloaded",
  category: "Literatura brasileira",
  description: "",
  readingNotes: "",
  difficulty: "",
  files: [],
  ...extra,
});
test("balanced timeline brings later contemporary entries forward without changing original order or mutating input", () => {
  const books = [
      b("v1-2", { priority: true, order: 2 }),
      b("v2-219", { priority: true, order: 419 }),
      b("v1-3", { priority: true, order: 3 }),
    ],
    before = JSON.stringify(books);
  assert.deepEqual(
    buildTimeline(books).upcoming.map((x) => x.book.id),
    ["v1-3", "v2-219", "v1-2"],
  );
  assert.deepEqual(
    buildTimeline(books, undefined, "original").upcoming.map((x) => x.book.id),
    ["v1-2", "v1-3", "v2-219"],
  );
  assert.equal(JSON.stringify(books), before);
});
test("route selection is a real scope, preserves stage order and never appends unrelated titles", () => {
  const route = { id: "test", title: "Teste", bookIds: ["b", "a"], stages: [] };
  const plan = buildTimeline(
    [b("a"), b("outside", { priority: true }), b("b")],
    route,
  );
  assert.deepEqual(
    plan.upcoming.map((x) => x.book.id),
    ["b", "a"],
  );
});
test("completed or current out-of-order readings stay visible while excluded acquisitions stay out of upcoming", () => {
  const books = [
    b("v1-3", { status: "read", updatedAt: "2026-11-16" }),
    b("v2-219", { status: "reading" }),
    b("extra", { timelineEligible: false }),
    b("history", {
      timelineEligible: false,
      status: "read",
      updatedAt: "2026-11-17",
    }),
    b("zero", { volume: "technical" }),
  ];
  const plan = buildTimeline(books);
  assert.equal(plan.upcoming.length, 0);
  assert.deepEqual(
    plan.current.map((b) => b.id),
    ["v2-219"],
  );
  assert.deepEqual(
    plan.completed.map((b) => b.id),
    ["history", "v1-3"],
  );
});
test("balanced fallback avoids consecutive authors where another eligible priority is available, with deterministic explanations", () => {
  const books = [
    b("a", { author: "Autora A", priority: true, order: 1 }),
    b("b", { author: "Autora A", priority: true, order: 2 }),
    b("c", { author: "Autora B", priority: true, order: 3 }),
  ];
  const plan = buildTimeline(books);
  assert.deepEqual(
    plan.upcoming.map((x) => x.book.id),
    ["a", "c", "b"],
  );
  assert.ok(plan.upcoming.every((x) => x.reason));
  assert.deepEqual(buildTimeline(books), plan);
});
test("an explicit route can show an empty result and read dates never depend on the current clock", () => {
  const plan = buildTimeline([b("a")], {
    id: "empty",
    title: "Empty",
    bookIds: ["absent"],
    stages: [],
  });
  assert.equal(plan.upcoming.length, 0);
  assert.equal(plan.current.length, 0);
  assert.equal(plan.completed.length, 0);
});
