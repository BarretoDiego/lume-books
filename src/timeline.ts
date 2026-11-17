import type { Book, ReadingRoute } from "./types";
import { eligibleForTimeline, normalize } from "./types.ts";
import { bookGroups } from "./groups.ts";
export type TimelineMode = "balanced" | "original";
// Editorial suggestions, not prerequisites or a claim about the reader's preferences.
const openings: [string, string][] = [
  ["v1-1", "Uma entrada pelo rap, aproximando as letras do disco da leitura."],
  [
    "v1-3",
    "O diário permite avançar em sessões curtas e conhecer uma voz em primeira pessoa.",
  ],
  [
    "v2-219",
    "Um romance contemporâneo com humor e fantástico amplia o percurso além dos clássicos.",
  ],
  ["v1-10", "A poesia narrativa muda o ritmo e convida à leitura em voz alta."],
  [
    "v1-5",
    "Um ensaio sobre cuidado e relações faz contraponto às narrativas de ficção.",
  ],
  [
    "v2-220",
    "Contos do Cariri permitem variar as vozes e escolher uma história por sessão.",
  ],
  [
    "v2-140",
    "O pensamento quilombola abre outra perspectiva sobre comunidade e território.",
  ],
  [
    "v2-237",
    "A ficção sobre uma narradora artificial conecta imaginação e tecnologia.",
  ],
  [
    "v1-2",
    "Os contos de Machado permitem experimentar sua ironia antes de um romance inteiro.",
  ],
  [
    "v2-233",
    "O romance contemporâneo aproxima trabalho, cotidiano e crítica social.",
  ],
  [
    "v1-6",
    "Os contos trazem outras vozes e favorecem pausas entre narrativas intensas.",
  ],
  [
    "v2-238",
    "Uma coletânea permite experimentar o horror antes de um romance longo do gênero.",
  ],
  ["v1-4", "Depois de formatos breves, um romance amplia o fôlego narrativo."],
  [
    "v2-221",
    "O cordel conecta poesia, história e cultura negra em outra forma de leitura.",
  ],
  [
    "v2-97",
    "Os ensaios sobre o ato de ler convidam a refletir sobre o próprio percurso.",
  ],
  [
    "v2-234",
    "Uma narrativa contemporânea acrescenta outro olhar para trabalho e relações raciais.",
  ],
  [
    "v1-9",
    "O ensaio aprofunda perguntas sobre raça, gênero e classe abertas pelas narrativas.",
  ],
  [
    "v2-222",
    "Um romance sobre carta e alfabetização retoma a relação entre linguagem e experiência.",
  ],
  [
    "v1-7",
    "A ficção de Graciliano traz outra construção de linguagem e do cotidiano.",
  ],
  [
    "v2-110",
    "Uma introdução histórica amplia as ferramentas para comparar ideias.",
  ],
  [
    "v2-139",
    "A investigação sobre IA conecta tecnologia a trabalho, poder e ambiente.",
  ],
  [
    "v1-11",
    "A narrativa de infância abre uma entrada na linguagem de Guimarães Rosa.",
  ],
];
const openingOrder = new Map(
  openings.map(([id, reason], index) => [id, { rank: index, reason }]),
);
function forms(book: Book) {
  return bookGroups(book, "form")[0];
}
function challenging(book: Book) {
  return /dific|dens|avanc|exigent/.test(normalize(book.difficulty || ""));
}
export function buildTimeline(
  books: Book[],
  route?: ReadingRoute,
  mode: TimelineMode = "balanced",
) {
  const routeOrder = new Map(route?.bookIds.map((id, i) => [id, i]) || []);
  const scope = books.filter(
    (b) => b.volume !== "technical" && (!route || routeOrder.has(b.id)),
  );
  const date = (b: Book) =>
    b.updatedAt && Number.isFinite(Date.parse(b.updatedAt))
      ? Date.parse(b.updatedAt)
      : 0;
  const completed = scope
    .filter((b) => b.status === "read")
    .sort((a, b) => date(b) - date(a) || a.id.localeCompare(b.id));
  const current = scope.filter((b) => b.status === "reading");
  const index = new Map(books.map((b, i) => [b.id, i]));
  const base = scope
    .filter(
      (b) =>
        eligibleForTimeline(b) && b.status !== "reading" && b.status !== "read",
    )
    .sort((a, b) =>
      route
        ? routeOrder.get(a.id)! - routeOrder.get(b.id)!
        : Number(b.priority) - Number(a.priority) ||
          (a.order ?? index.get(a.id)!) - (b.order ?? index.get(b.id)!),
    );
  if (route || mode === "original")
    return {
      current,
      completed,
      upcoming: base.map((book) => ({
        book,
        reason: route
          ? `Etapa do roteiro: ${route.stages.find((s) => s.bookIds.includes(book.id))?.title || route.title}.`
          : "Posição preservada na ordem de prioridades e cadastro do acervo.",
      })),
    };
  const traits = new Map(
    scope.map((b) => [b.id, { form: forms(b), challenging: challenging(b) }]),
  );
  const form = (b: Book) => traits.get(b.id)!.form;
  const hard = (b: Book) => traits.get(b.id)!.challenging;
  const pending = [...base],
    upcoming: { book: Book; reason: string }[] = [];
  let previous = current.at(-1) || completed[0];
  while (pending.length) {
    const curated = pending
      .filter((b) => openingOrder.has(b.id))
      .sort(
        (a, b) => openingOrder.get(a.id)!.rank - openingOrder.get(b.id)!.rank,
      );
    let book: Book, reason: string;
    if (curated.length) {
      book =
        curated.find((b) => !previous || b.author !== previous.author) ||
        curated[0];
      reason = openingOrder.get(book.id)!.reason;
    } else {
      const rank = new Map(pending.map((b, i) => [b.id, i]));
      const score = (b: Book) =>
        (b.priority ? 40 : 0) +
        (b.filePresent || b.ownedPhysical || b.acquisitionStatus === "purchased"
          ? 3
          : 0) -
        (rank.get(b.id)! / Math.max(1, pending.length)) * 10 -
        (previous && b.author === previous.author ? 20 : 0) -
        (previous && form(b) === form(previous) ? 5 : 0) -
        (previous && hard(b) && hard(previous) ? 5 : 0);
      book = [...pending].sort(
        (a, b) => score(b) - score(a) || rank.get(a.id)! - rank.get(b.id)!,
      )[0];
      reason =
        previous &&
        book.author !== previous.author &&
        form(book) !== form(previous)
          ? `Muda a autoria e o formato em relação à leitura anterior (${form(book).toLowerCase()}).`
          : previous && book.author !== previous.author
            ? "Traz outra autoria, mantendo o percurso de prioridades."
            : "Continua o percurso de prioridades desta seleção.";
    }
    upcoming.push({ book, reason });
    pending.splice(pending.indexOf(book), 1);
    previous = book;
  }
  return { current, completed, upcoming };
}
