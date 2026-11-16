import test from "node:test";
import assert from "node:assert/strict";
import { narrationCue } from "../shared/narration.mjs";
test("word cue uses media timestamps and source character offsets, never invents positions from playback speed", () => {
  const segment = {
    charStart: 100,
    charEnd: 135,
    text: "Uma leitura com voz.",
    words: [
      { start: 0.2, end: 0.7, from: 0, to: 3 },
      { start: 0.8, end: 1.4, from: 4, to: 11 },
    ],
  };
  assert.deepEqual(narrationCue(segment, 0.3), {
    start: 100,
    end: 103,
    timed: true,
  });
  assert.deepEqual(narrationCue(segment, 0.75), {
    start: 100,
    end: 103,
    timed: true,
  });
  assert.deepEqual(narrationCue(segment, 1), {
    start: 104,
    end: 111,
    timed: true,
  });
  assert.deepEqual(narrationCue(segment, 3), {
    start: 104,
    end: 111,
    timed: true,
  });
});
test("legacy segments and malformed timestamps keep the complete narrated excerpt highlighted", () => {
  const segment = {
    charStart: 55,
    charEnd: 91,
    text: "Um trecho sem marcação de palavras.",
  };
  assert.deepEqual(narrationCue(segment, 4), {
    start: 55,
    end: 91,
    timed: false,
  });
  assert.deepEqual(
    narrationCue(
      { ...segment, words: [{ start: 1, end: 0, from: 2, to: 5 }] },
      1,
    ),
    { start: 55, end: 91, timed: false },
  );
});
import { DOMParser } from "@xmldom/xmldom";
import { readingText, readingTextIndex } from "../shared/text-locator.mjs";
test("read-along character index matches the narration normalization through blocks, inline tags and accents", () => {
  for (const source of [
    "<body><h1>Título</h1><p>Olá <em>você</em>!</p><p>Outra linha.</p></body>",
    "<body>  <p>Uma\n  frase<br/>e outra.</p><script>fora</script></body>",
    "<body><p>ábç 😀 fim</p></body>",
  ]) {
    const doc = new DOMParser().parseFromString(source, "text/xml");
    const index = readingTextIndex(doc.documentElement);
    assert.equal(index.text, readingText(doc.documentElement));
    for (let i = 0; i < index.text.length; i++) {
      const point = index.at(i);
      if (index.text[i] !== " ")
        assert.equal(point.node.nodeValue[point.offset], index.text[i]);
    }
    assert.ok(index.at(index.text.length));
  }
});

import { narrationTime } from "../shared/narration.mjs";
test("text seeks use the timestamp of the clicked word, with a clear excerpt fallback for unaligned audio", () => {
  const segment = {
    charStart: 100,
    charEnd: 120,
    text: "Uma leitura com voz.",
    words: [
      { start: 0.4, end: 0.8, from: 0, to: 3 },
      { start: 2.1, end: 3, from: 4, to: 11 },
      { start: 4, end: 5, from: 12, to: 15 },
    ],
  };
  assert.deepEqual(narrationTime(segment, 107), {
    time: 2.1,
    offset: 104,
    timed: true,
  });
  assert.deepEqual(narrationTime(segment, 112), {
    time: 4,
    offset: 112,
    timed: true,
  });
  assert.deepEqual(narrationTime(segment, 99), {
    time: 0.4,
    offset: 100,
    timed: true,
  });
  assert.deepEqual(narrationTime({ ...segment, words: [] }, 110), {
    time: 0,
    offset: 100,
    timed: false,
  });
});
test("inverse text lookup preserves canonical positions through paragraphs, inline tags and UTF16", () => {
  const doc = new DOMParser().parseFromString(
    "<body><p>Olá <em>você</em>!</p><p>Outro 😀 fim.</p><script>ignorado</script></body>",
    "text/xml",
  );
  const index = readingTextIndex(doc.documentElement);
  for (let i = 0; i < index.text.length; i++) {
    if (index.text[i] === " ") continue;
    const point = index.at(i);
    assert.equal(index.offsetOf(point.node, point.offset), i);
  }
  const ignored = doc.getElementsByTagName("script")[0].firstChild;
  assert.equal(index.offsetOf(ignored, 0), null);
});

test("conversion navigation is excluded identically from narration and read-along", () => {
  const doc = new DOMParser().parseFromString(
    '<body><nav data-reader-skip="true"><a>Ver página original 1</a></nav><p>Texto real do livro.</p></body>',
    "text/xml",
  );
  assert.equal(readingText(doc.documentElement), "Texto real do livro.");
  assert.equal(
    readingTextIndex(doc.documentElement).text,
    "Texto real do livro.",
  );
});
