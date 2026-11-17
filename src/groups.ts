import type { Book } from "./types.ts";
import { normalize } from "./types.ts";
export type GroupMode = "theme" | "form" | "region" | "author" | "curated";
export const groupModes: Record<GroupMode, string> = {
  theme: "Temas", form: "Formas e gêneros", region: "Territórios", author: "Autoria", curated: "Seleções",
};
export function bookGroups(book: Book, mode: GroupMode): string[] {
  if (mode === "author") return [book.author];
  if (mode === "curated") return [...(book.ownedPhysical ? ["Minha estante física"] : []), ...(book.curatedGroups || [])];
  const category = normalize(book.category);
  if (mode === "region") {
    const groups = new Set<string>();
    if (book.region) groups.add(book.region);
    if (/nordeste/.test(category + normalize(book.collection))) groups.add("Nordeste");
    if (/brasil|nordeste/.test(category) || book.collection === "Nordeste") groups.add("Brasil");
    if (/america latina|latino-american/.test(category)) groups.add("América Latina");
    if (/african/.test(category)) groups.add("África");
    if (/asiatic|mandarim/.test(category)) groups.add("Ásia");
    return groups.size ? [...groups] : ["Sem recorte territorial"];
  }
  if (mode === "form") {
    const groups = new Set<string>();
    const text = normalize(book.description);
    if (book.volume === "hq") groups.add(/manga/.test(category) ? "Mangá" : "História em quadrinhos");
    if (/poesi|cordel/.test(category) || /poemas|poetica|poesia/.test(text)) groups.add("Poesia e cordel");
    if (/contos/.test(category) || /^contos|coletanea de contos/.test(text)) groups.add("Contos");
    if (/romance/.test(category) || /^romance|narrativa ficcional/.test(text)) groups.add("Romance");
    if (/ficcao cientifica/.test(category)) groups.add("Ficção científica");
    if (/fantasia|horror/.test(category)) groups.add("Fantasia e horror");
    if (/memoria/.test(category) || /^relato autobiografico|autobiografia/.test(text)) groups.add("Memórias e relatos");
    if (/literatura|ficcao|classico/.test(category)) groups.add("Literatura");
    return groups.size ? [...groups] : ["Ensaios e não ficção"];
  }
  const rules: [string, RegExp][] = [
    ["Literatura e imaginação", /literatura|poesi|ficcao|romance|contos|classico|cordel|fantasia|horror/],
    ["Sociedade e política", /socie|politic|trabalho|periferia|economia|marx|capital|racial|raca|classe/],
    ["História e memória", /histori|memoria|coloniza|canudos|escrav|origens/],
    ["Raça e cultura negra", /negr|racial|raca|african|escrav/],
    ["Gênero e afetos", /genero|sexual|trans|mulher|afet|relacoes/],
    ["Filosofia e pensamento", /filosof|pensamento|identidade/],
    ["Ciência e tecnologia", /ciencia|metodo|tecnolog|futuro|cognicao/],
    ["Educação e linguagens", /educa|aprend|lingua|linguag|frances|mandarim/],
    ["Natureza e territórios", /ecolog|territ|geograf|nordeste|regional/],
    ["Cultura e artes", /cultura|musica|artes|hip hop|quadrinh|hq|manga/],
  ];
  const matches = rules.filter(([, pattern]) => pattern.test(category)).map(([label]) => label);
  return matches.length ? matches : ["Outros temas"];
}
