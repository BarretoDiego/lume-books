import type { Contents, Rendition } from "epubjs";
import type { ReaderSettings } from "./types";

export function sanitizeDocument(doc: Document) {
  doc.querySelectorAll("p").forEach((paragraph) => {
    if (
      !paragraph.textContent?.trim() &&
      !paragraph.querySelector("img,svg,table,audio,video")
    )
      paragraph.setAttribute("data-reader-empty", "true");
  });
  doc
    .querySelectorAll("script,iframe,object,embed,form,meta[http-equiv],base")
    .forEach((element) => element.remove());
  for (const element of doc.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      if (
        /^on/i.test(attribute.name) ||
        ((attribute.name === "href" ||
          attribute.name === "src" ||
          attribute.name === "xlink:href") &&
          /^\s*(javascript|vbscript|file):/i.test(attribute.value))
      )
        element.removeAttribute(attribute.name);
    }
  }
  const head = doc.querySelector("head");
  if (head) {
    const meta = doc.createElementNS("http://www.w3.org/1999/xhtml", "meta");
    meta.setAttribute("http-equiv", "Content-Security-Policy");
    meta.setAttribute(
      "content",
      "default-src 'none'; script-src 'none'; connect-src 'none'; img-src blob: data:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline' blob: data:; media-src blob: data:; frame-src 'none'; form-action 'none'; base-uri 'none'",
    );
    head.prepend(meta);
  }
}
const fontFamilies = {
  lora: '"Reader Lora", Georgia, serif',
  sans: '"Reader Sans", Arial, sans-serif',
  georgia: "Georgia, serif",
  times: '"Times New Roman", serif',
  verdana: "Verdana, sans-serif",
  mono: '"Courier New", monospace',
  publisher: "inherit",
};
export function applyDocumentStyle(
  doc: Document,
  settings: ReaderSettings,
  colors: { background: string; text: string },
  language = "pt",
) {
  doc.documentElement.setAttribute("lang", language);
  let style = doc.getElementById(
    "biblioteca-reader-style",
  ) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "style",
    ) as HTMLStyleElement;
    style.id = "biblioteca-reader-style";
    (doc.head || doc.querySelector("head"))?.append(style);
  }
  const font =
    settings.font === "publisher"
      ? ""
      : `font-family:${fontFamilies[settings.font]} !important;`;
  style.textContent = `
    @font-face{font-family:"Reader Lora";src:url("${location.origin}/fonts/Lora.woff2") format("woff2");font-weight:400 700;font-display:swap;}
    @font-face{font-family:"Reader Sans";src:url("${location.origin}/fonts/SourceSans.woff2") format("woff2");font-weight:400 700;font-display:swap;}
    html{color-scheme:${settings.theme === "night" ? "dark" : "light"};background:${colors.background} !important;}
    body{background:${colors.background} !important;color:${colors.text} !important;font-size:${settings.fontSize}px !important;${font}line-height:${settings.lineHeight} !important; padding:20px ${settings.margin}px !important;box-sizing:border-box;}
    body p,body li,body div,body blockquote,body dd,body td{${font}font-size:1em !important;color:inherit !important;line-height:${settings.lineHeight} !important;letter-spacing:${settings.letterSpacing}px !important;word-spacing:${settings.wordSpacing}px !important;}
    body p{text-align:${settings.align} !important;margin-top:0 !important;margin-bottom:${settings.paragraphSpacing}em !important;text-indent:${settings.indent ? "1.4em" : "0"} !important;hyphens:${settings.hyphenate ? "auto" : "none"} !important;overflow-wrap:break-word;}
    body h1,body h2,body h3,body h4{${font}color:${colors.text} !important;line-height:1.3 !important;break-after:avoid;}
    body span,body a,body strong,body em{color:inherit !important;}
    body p span,body li span{font-size:inherit !important;${font}}
    body p[data-reader-empty]{margin:0 !important;padding:0 !important;height:0 !important;min-height:0 !important;line-height:0 !important;font-size:0 !important;}
    body p[data-reader-empty] br{display:none !important;}
    body a{text-decoration:underline;text-underline-offset:3px;}
    img,svg,video{max-width:100% !important;max-height:85vh !important;object-fit:contain;}
    .source[data-reader-skip="true"]{font:12px/1.35 sans-serif !important;margin:.5em 0 !important;break-inside:avoid;}
    .source[data-reader-skip="true"] a{font:inherit !important;}
    .facsimile img{max-height:calc(100vh - 5em) !important;}
    .source + .facsimile img{max-height:calc(100vh - 8em) !important;}
    table{max-width:100%;} pre{white-space:pre-wrap;} ::selection{background:#e3b66680;}
  `;
}
export function applyContentStyle(
  contents: Contents,
  settings: ReaderSettings,
  colors: { background: string; text: string },
  language = "pt",
) {
  applyDocumentStyle(contents.document, settings, colors, language);
}
export function contentsOf(rendition: Rendition): Contents[] {
  const contents = rendition.getContents() as unknown as Contents[] | Contents;
  return Array.isArray(contents) ? contents : contents ? [contents] : [];
}
