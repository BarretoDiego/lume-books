import { RotateCcw, Download, Upload } from "lucide-react";
import { DEFAULT_SETTINGS, type ReaderSettings } from "./types";
import { usePublicAccess } from "../PublicAccess";

type Props = {
  settings: ReaderSettings;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onRestore: (file: File) => void;
};
export default function ReaderSettingsPanel({
  settings,
  onChange,
  onRestore,
}: Props) {
  const {canSave:canWrite}=usePublicAccess();
  const range = (
    key:
      | "fontSize"
      | "lineHeight"
      | "letterSpacing"
      | "wordSpacing"
      | "paragraphSpacing"
      | "margin"
      | "width"
      | "brightness",
    label: string,
    min: number,
    max: number,
    step: number,
    unit = "",
  ) => (
    <label className="reader-range" key={key}>
      <span>
        {label}
        <output>
          {settings[key]}
          {unit}
        </output>
      </span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={settings[key]}
        onChange={(event) => onChange({ [key]: Number(event.target.value) })}
      />
    </label>
  );
  return (
    <div className="reader-settings">
      <fieldset>
        <legend>Aparência</legend>
        <div className="reader-themes">
          {(
            [
              ["paper", "Claro"],
              ["sepia", "Sépia"],
              ["night", "Noturno"],
              ["forest", "Verde"],
              ["custom", "Pessoal"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              className={`reader-theme-swatch theme-${value}`}
              aria-pressed={settings.theme === value}
              onClick={() => onChange({ theme: value })}
            >
              <span aria-hidden="true">Aa</span>
              {label}
            </button>
          ))}
        </div>
        {settings.theme === "custom" && (
          <div className="reader-color-inputs">
            <label>
              Papel
              <input
                type="color"
                value={settings.customBackground}
                onChange={(e) => onChange({ customBackground: e.target.value })}
              />
            </label>
            <label>
              Texto
              <input
                type="color"
                value={settings.customText}
                onChange={(e) => onChange({ customText: e.target.value })}
              />
            </label>
          </div>
        )}
        {range("brightness", "Luminosidade da página", 60, 120, 5, "%")}
      </fieldset>
      <fieldset>
        <legend>Tipografia</legend>
        <label className="reader-select">
          Fonte
          <select
            aria-label="Fonte"
            value={settings.font}
            onChange={(e) =>
              onChange({ font: e.target.value as ReaderSettings["font"] })
            }
          >
            <option value="lora">Lora — literária</option>
            <option value="sans">Source Sans — sem serifa</option>
            <option value="georgia">Georgia</option>
            <option value="times">Times New Roman</option>
            <option value="verdana">Verdana</option>
            <option value="mono">Monoespaçada</option>
            <option value="publisher">Fonte da edição</option>
          </select>
        </label>
        {range("fontSize", "Tamanho da fonte", 12, 40, 1, " px")}
        {range("lineHeight", "Altura das linhas", 1.2, 2.5, 0.05)}
        {range("letterSpacing", "Espaço entre letras", -0.5, 3, 0.1, " px")}
        {range("wordSpacing", "Espaço entre palavras", 0, 8, 0.5, " px")}
        {range("paragraphSpacing", "Espaço entre parágrafos", 0, 2, 0.1, " em")}
        <label className="reader-select">
          Alinhamento
          <select
            aria-label="Alinhamento"
            value={settings.align}
            onChange={(e) =>
              onChange({ align: e.target.value as ReaderSettings["align"] })
            }
          >
            <option value="justify">Justificado</option>
            <option value="left">À esquerda</option>
          </select>
        </label>
        <label className="reader-check">
          <input
            type="checkbox"
            checked={settings.hyphenate}
            onChange={(e) => onChange({ hyphenate: e.target.checked })}
          />
          Hifenização
        </label>
        <label className="reader-check">
          <input
            type="checkbox"
            checked={settings.indent}
            onChange={(e) => onChange({ indent: e.target.checked })}
          />
          Recuo de primeira linha
        </label>
      </fieldset>
      <fieldset>
        <legend>Página e movimento</legend>
        <label className="reader-select">
          Modo de leitura
          <select
            aria-label="Modo de leitura"
            value={settings.flow}
            onChange={(e) =>
              onChange({ flow: e.target.value as ReaderSettings["flow"] })
            }
          >
            <option value="paginated">Páginas</option>
            <option value="scrolled-doc">Rolagem por capítulo</option>
          </select>
        </label>
        <label className="reader-select">
          Colunas
          <select
            aria-label="Colunas"
            value={settings.columns}
            disabled={settings.flow !== "paginated"}
            onChange={(e) =>
              onChange({ columns: e.target.value as ReaderSettings["columns"] })
            }
          >
            <option value="auto">Automático</option>
            <option value="single">Uma página</option>
            <option value="double">Duas páginas em telas largas</option>
          </select>
        </label>
        {range("width", "Largura da leitura", 480, 1600, 40, " px")}
        {range("margin", "Margens da página", 8, 100, 4, " px")}
        <label className="reader-select">
          Transição de página
          <select
            aria-label="Transição de página"
            value={settings.effect}
            onChange={(e) =>
              onChange({ effect: e.target.value as ReaderSettings["effect"] })
            }
          >
            <option value="slide">Deslizar suavemente</option>
            <option value="fade">Dissolver</option>
            <option value="none">Sem animação</option>
          </select>
        </label>
        <p className="reader-hint">
          As transições respeitam a preferência de movimento reduzido do
          dispositivo.
        </p>
      </fieldset>
      <button
        className="reader-outline"
        onClick={() => onChange(DEFAULT_SETTINGS)}
      >
        <RotateCcw size={16} />
        Restaurar aparência padrão
      </button>
      {canWrite ? <fieldset>
        <legend>Seus dados de leitura</legend>
        <p className="reader-hint">
          Posição, marcadores, destaques e ajustes são salvos na biblioteca. Este
          backup é separado das notas do catálogo.
        </p>
        <a className="reader-outline" href="/api/reader/backup">
          <Download size={16} />
          Exportar leituras e ajustes
        </a>
        <label className="reader-outline reader-import">
          <Upload size={16} />
          Restaurar backup do leitor
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onRestore(file);
              e.target.value = "";
            }}
          />
        </label>
      </fieldset> : <p className="reader-hint">Na leitura pública, ajustes e marcações valem apenas nesta sessão. <a href="/admin">Entre na administração</a> para guardar e sincronizar seu progresso.</p>}
      <p className="reader-hint">
        Atalhos: ← → para navegar, Esc para fechar o painel e F para tela cheia.
        Selecione um trecho para destacar ou anotar.
      </p>
    </div>
  );
}
