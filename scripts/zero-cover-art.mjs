// Original collection artwork. These jackets identify catalog references, not publishers' editions.
const themes = {
  "Matemática e medidas": {
    ink: "#244f6c",
    paper: "#edf2ed",
    accent: "#a8c8c1",
    art: "mathematics",
  },
  "Ciências fundamentais": {
    ink: "#424f74",
    paper: "#f0f0eb",
    accent: "#c1c5d6",
    art: "science",
  },
  "Conhecimento geral": {
    ink: "#5a526f",
    paper: "#f2efe9",
    accent: "#cac3d5",
    art: "knowledge",
  },
  "Sobrevivência e saúde": {
    ink: "#774e51",
    paper: "#f5efeb",
    accent: "#d8b8ac",
    art: "health",
  },
  "Agricultura e alimentos": {
    ink: "#3f6048",
    paper: "#eef1e8",
    accent: "#c0cfa5",
    art: "agriculture",
  },
  "Água, saneamento e construção": {
    ink: "#2d6571",
    paper: "#ecf2f0",
    accent: "#a9cbd1",
    art: "water",
  },
  "Materiais e ferramentas": {
    ink: "#73583e",
    paper: "#f2efe7",
    accent: "#d0c0a2",
    art: "tools",
  },
  "Energia e eletricidade": {
    ink: "#785a28",
    paper: "#f5f0e3",
    accent: "#dbc792",
    art: "energy",
  },
  "Eletrônica e computação": {
    ink: "#315d5d",
    paper: "#edf2ef",
    accent: "#aec8bd",
    art: "computing",
  },
  "Comunicação e navegação": {
    ink: "#355373",
    paper: "#edf0f2",
    accent: "#b7c9dc",
    art: "navigation",
  },
  "Proteção ambiental": {
    ink: "#356554",
    paper: "#edf2e9",
    accent: "#b7cdac",
    art: "environment",
  },
  "Organização social e ensino": {
    ink: "#6a4e67",
    paper: "#f3eef0",
    accent: "#d2bdcd",
    art: "teaching",
  },
};
const line = (x1, y1, x2, y2, extra = "") =>
  `<path d="M${x1} ${y1}L${x2} ${y2}" ${extra}/>`;
const circle = (x, y, r, extra = "") =>
  `<circle cx="${x}" cy="${y}" r="${r}" ${extra}/>`;
const leaf = (x, y, s = 1, flip = 1) =>
  `<g transform="translate(${x} ${y}) scale(${flip * s} ${s})"><path d="M0 0C-58-4-76-58-55-95C-12-89 15-42 0 0Z"/><path d="M0 0L-48-81M-14-24L-42-30M-25-45L-54-54M-37-65L-57-70"/></g>`;
const rays = (cx, cy, inner, outer, count) =>
  Array.from({ length: count }, (_, i) => {
    const a = (i * 2 * Math.PI) / count;
    return line(
      cx + Math.cos(a) * inner,
      cy + Math.sin(a) * inner,
      cx + Math.cos(a) * outer,
      cy + Math.sin(a) * outer,
    );
  }).join("");
function drawing(kind) {
  switch (kind) {
    case "mathematics":
      return `<path d="M38 230H430M75 265V23M73 232C155 232 185 208 225 132S323 19 402 34"/><path d="M120 227L354 53L354 227Z" opacity=".42"/><path d="M145 227A25 25 0 0 0 139 211M325 227V201H354"/>${Array.from({ length: 10 }, (_, i) => line(90 + i * 29, 228, 90 + i * 29, 235)).join("")}${Array.from({ length: 7 }, (_, i) => line(70, 48 + i * 27, 79, 48 + i * 27)).join("")}<circle cx="225" cy="132" r="5" fill="currentColor"/><path d="M225 132V230M75 132H225" stroke-dasharray="5 7" opacity=".45"/><text x="409" y="254">x</text><text x="48" y="29">y</text><text x="240" y="120">f(x)</text>`;
    case "science":
      return `<g transform="translate(246 145) rotate(-20)"><ellipse rx="163" ry="65"/><ellipse rx="163" ry="65" transform="rotate(60)"/><ellipse rx="163" ry="65" transform="rotate(120)"/>${circle(0, 0, 20)}${circle(151, 25, 7, 'fill="currentColor"')}${circle(-93, 107, 7, 'fill="currentColor"')}${circle(-60, -119, 7, 'fill="currentColor"')}</g><path d="M40 270C90 228 125 312 175 270S260 228 310 270S395 312 440 270" opacity=".5"/>`;
    case "knowledge":
      return `<path d="M232 74C162 25 90 43 38 73V238C103 210 165 215 232 253C298 215 365 210 430 238V73C369 42 302 27 232 74ZM232 74V253"/><path d="M49 253C112 228 177 238 232 268C295 238 363 228 420 253M72 92C121 73 166 79 205 98M72 116C121 97 166 103 205 122M72 140C121 121 166 127 205 146M72 164C121 145 166 151 205 170M260 98C308 78 352 74 399 92M260 122C308 102 352 98 399 116M260 146C308 126 352 122 399 140M260 170C308 150 352 146 399 164" opacity=".65"/>${circle(232, 23, 8)}`;
    case "health":
      return `<path d="M132 30V73C132 148 242 149 242 73V30M121 29H142M232 29H253M187 131V190C187 279 352 281 352 192V166"/>${circle(352, 140, 29)}${circle(352, 140, 18)}<path d="M50 216H79L92 194L110 246L126 216H156M242 216H271L286 192L305 246L320 216H414" opacity=".6"/><path d="M60 57C72 20 115 15 148 22M253 22C284 15 320 22 330 57" stroke-dasharray="3 8" opacity=".4"/>`;
    case "agriculture":
      return `<path d="M235 286V37M235 105L184 70M235 139L285 103M235 175L179 140M235 208L291 169"/>${leaf(233, 192, 0.62)}${leaf(237, 226, 0.68, -1)}${leaf(230, 126, 0.48)}${leaf(240, 157, 0.56, -1)}<path d="M46 264C107 228 155 240 199 264M275 264C325 228 378 238 432 264M46 283C107 247 155 259 199 283M275 283C325 247 378 257 432 283" opacity=".65"/>${circle(371, 61, 25)}${rays(371, 61, 36, 44, 12)}`;
    case "water":
      return `<path d="M40 264H428M73 263V148L178 64L284 148V263M58 159L178 63L298 159M145 263V179H212V263M322 262V162H415V262M322 183H415M322 218H415M297 235H321M178 64V36H376V110"/><path d="M367 121C368 108 376 98 376 98C376 98 387 112 387 122A10 10 0 0 1 367 121Z"/><path d="M331 234C343 224 353 245 366 234S390 224 407 234M331 248C343 238 353 259 366 248S390 238 407 248" opacity=".6"/>`;
    case "tools":
      return `<g transform="translate(188 157)">${circle(0, 0, 82)}${circle(0, 0, 53)}${circle(0, 0, 20)}${rays(0, 0, 82, 104, 16)}<path d="M0-53V-20M53 0H20M0 53V20M-53 0H-20"/></g><path d="M318 31V254H398M318 52H392V110H353M353 79V282M306 254V283H391M366 156H414M366 174H397M366 192H414M366 210H397"/><path d="M61 278H268M61 269V287M268 269V287" opacity=".55"/>`;
    case "energy":
      return `<path d="M115 264L146 75L177 264M146 75V61M146 74L73 41Q60 35 65 29Q73 23 84 31L146 74L193 14Q201 5 207 10Q213 17 202 27L146 74L165 157Q168 169 160 171Q151 170 152 157L146 74"/><path d="M280 178H423V267H280ZM280 200H423M280 223H423M280 245H423M316 178V267M352 178V267M388 178V267"/><path d="M48 280H440M239 126L272 89L256 122H283L248 157L260 126Z"/>${circle(368, 61, 28)}${rays(368, 61, 41, 53, 16)}`;
    case "computing":
      return `<rect x="150" y="86" width="157" height="148" rx="6"/><rect x="174" y="110" width="109" height="100" rx="3"/>${Array.from({ length: 6 }, (_, i) => line(163 + i * 24, 64, 163 + i * 24, 85) + line(163 + i * 24, 235, 163 + i * 24, 257) + line(129, 99 + i * 24, 150, 99 + i * 24) + line(307, 99 + i * 24, 330, 99 + i * 24)).join("")}<path d="M177 63V36H82V105H48M225 63V17H376V74H417M129 171H81V248H48M330 123H380V196H425M273 257V290H369V254M81 155H33M378 108H434"/>${[
        [48, 105],
        [417, 74],
        [48, 248],
        [425, 196],
        [369, 254],
        [33, 155],
        [434, 108],
      ]
        .map(([x, y]) => circle(x, y, 6))
        .join("")}<path d="M198 156H259M228 126V187" opacity=".6"/>`;
    case "navigation":
      return `<g transform="translate(239 156)">${circle(0, 0, 111)}${circle(0, 0, 91)}<ellipse rx="45" ry="91"/><path d="M-91 0H91M-76-49H76M-76 49H76M0-91V91" opacity=".45"/><path d="M0-133L23-20L0 0L-23 20L0 133L23 20L0 0L-23-20Z" fill="currentColor" fill-opacity=".08"/><path d="M-134 0L-20-23L0 0L20 23L134 0L20-23L0 0L-20 23Z" fill="currentColor" fill-opacity=".08"/>${rays(0, 0, 112, 120, 32)}<text x="-8" y="-139">N</text></g>`;
    case "environment":
      return `<path d="M44 265C92 217 135 250 174 225S239 203 272 229S360 223 429 259M44 285C92 237 135 270 174 245S239 223 272 249S360 243 429 279"/><path d="M235 254V101M235 148L195 117M235 184L283 153"/>${leaf(233, 185, 0.9)}${leaf(238, 220, 0.95, -1)}<path d="M77 180C77 159 97 135 97 135C97 135 117 159 117 180A20 20 0 0 1 77 180Z"/>${circle(370, 78, 31)}${rays(370, 78, 44, 52, 12)}`;
    case "teaching":
      return `<path d="M230 155C170 123 100 124 47 149V272C111 245 171 248 230 282C293 248 353 245 417 272V149C357 124 292 123 230 155ZM230 155V282M78 173C118 158 160 163 199 180M78 198C118 183 160 188 199 205M78 223C118 208 160 213 199 230M261 180C303 163 346 158 388 173M261 205C303 188 346 183 388 198M261 230C303 213 346 208 388 223"/><path d="M131 93L202 40L286 65L345 34M202 40L237 113L286 65" opacity=".5"/>${[
        [131, 93],
        [202, 40],
        [286, 65],
        [345, 34],
        [237, 113],
      ]
        .map(([x, y]) => circle(x, y, 8))
        .join("")}`;
    default:
      return drawing("knowledge");
  }
}
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
export function coverTheme(book) {
  return themes[book.category] || themes["Conhecimento geral"];
}
export function coverDisplayTitle(book) {
  return book.title.replace(
    /^(?:Hesperian|WHO|FAO|Embrapa|Practical Action|Open Source Ecology|OSHW Association|OSE|US DOE|USGS|UNESCO|NASA|NOAA|EPA|Kiwix|OpenStax|LibreTexts|MIT OCW)\s*[—:]\s*/i,
    "",
  );
}
export function coverSvg(book, { lines, size, areaLines, fonts }) {
  const { ink, paper, accent, art } = coverTheme(book);
  const title = lines
    .map(
      (line, i) =>
        `<tspan x="49" dy="${i ? size * 1.18 : 0}">${esc(line)}</tspan>`,
    )
    .join("");
  const area = areaLines
    .map((line, i) => `<tspan x="49" dy="${i ? 25 : 0}">${esc(line)}</tspan>`)
    .join("");
  const artworkY = Math.max(
    370,
    Math.min(452, 177 + lines.length * size * 1.18 + 25),
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="840" viewBox="0 0 600 840" role="img" aria-label="${esc("Capa da coleção: " + book.title)}"><style>@font-face{font-family:Lora;src:url(data:font/woff2;base64,${fonts.lora}) format('woff2');font-weight:100 900}@font-face{font-family:Source;src:url(data:font/woff2;base64,${fonts.source}) format('woff2');font-weight:100 900}text{stroke:none;fill:${ink};font-family:Source,sans-serif}</style><rect width="600" height="840" fill="${paper}"/><rect width="12" height="840" fill="${ink}"/><path d="M19 0V840" stroke="${ink}" stroke-opacity=".15"/><text x="49" y="60" font-size="21" font-weight="650">Biblioteca Zero</text><path d="M49 80H551" stroke="${ink}" stroke-opacity=".3"/><text x="49" y="116" font-size="19" opacity=".8">${area}</text><text x="49" y="${areaLines.length > 1 ? 211 : 183}" style="font-family:Lora,Georgia,serif" font-size="${size}" font-weight="550">${title}</text><path d="M42 ${artworkY + 200}C100 ${artworkY + 110} 197 ${artworkY + 237} 297 ${artworkY + 146}S472 ${artworkY + 30} 554 ${artworkY + 145}V715H42Z" fill="${accent}" fill-opacity=".55"/><g transform="translate(53 ${artworkY}) scale(1.03 .83)" fill="none" stroke="${ink}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="color:${ink}"><g font-size="22">${drawing(art)}</g></g><path d="M49 741H551" stroke="${ink}" stroke-opacity=".35"/><text x="49" y="774" font-size="18" font-weight="600">${esc(book.kind || "Referência")}</text><text x="49" y="807" font-size="18" opacity=".78">${esc(book.author)}</text></svg>`;
}
export const coverAreas = Object.keys(themes);
