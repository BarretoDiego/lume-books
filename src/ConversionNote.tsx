import type { FileRecord } from "./types";

export function ConversionNote({ file }: { file: FileRecord }) {
  const quality = file.quality;
  if (quality?.conversionKind === "zip-ocr-transcription") {
    return (
      <div className="file-quality-note conversion-note">
        <strong>Transcrição OCR · conteúdo parcial</strong>
        <span>
          Texto recebido em ZIP, sem as imagens. Há páginas sem texto; a versão
          integral ainda precisa ser conferida.
        </span>
      </div>
    );
  }
  if (quality?.conversionKind !== "pdf-to-epub") return null;
  const visual = quality.layout === "image-pages";
  return (
    <div className="file-quality-note conversion-note">
      <strong>
        {visual
          ? "EPUB visual · páginas preservadas"
          : "EPUB com texto e páginas originais"}
      </strong>
      {Number(quality.totalParts) > 1 && (
        <span>
          Parte {Number(quality.part)} de {Number(quality.totalParts)} · páginas{" "}
          {Number(quality.pageStart)}–{Number(quality.pageEnd)} do PDF.
        </span>
      )}
      {!visual && (
        <span>
          No leitor, use “Ver página original” para consultar a reprodução de
          cada página.
        </span>
      )}
      {Number(quality.ocrPages) > 0 && (
        <span>
          OCR automático; o texto pode conter erros de reconhecimento.
        </span>
      )}
      {quality.technicalFiguresPreserved === true && (
        <span>
          Fórmulas, tabelas e diagramas estão preservados nas páginas originais.
        </span>
      )}
      {visual && (
        <span>
          Esta versão mantém as imagens; não oferece texto selecionável para
          narração.
        </span>
      )}
    </div>
  );
}
