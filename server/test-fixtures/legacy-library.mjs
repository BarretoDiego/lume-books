import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function writeLegacyLibrary(root) {
  await mkdir(path.join(root, "_catalogo"), { recursive: true });
  await writeFile(path.join(root, "README.md"), [
    "# Acervo de teste",
    "## Volume 1",
    "### 1. Literatura brasileira",
    "| 1 | Contos de teste | Autoria fictícia | Contos | Inicial | | ⬜ |",
    "| 2 | Papéis avulsos | Machado de Assis | Contos | Inicial | | 📥 |",
    "| 13 | Caderno em PDF | Autoria fictícia | Ensaio | Inicial | | ⬜ |",
    "## Volume 2",
    "### 1. Francês",
    "| Le Cahier | Autoria fictícia | ✅ |",
    "## Quadrinhos",
    "### 1. Ficção",
    "| A Viagem | Autoria fictícia | 📖 |",
    "",
  ].join("\n"));
  const metadata = Array(13).fill("");
  metadata[0] = "2";
  metadata[9] = "Descrição do catálogo TSV.";
  metadata[12] = "https://acervo.example.org/papeis";
  await writeFile(path.join(root, "_catalogo/biblioteca_pessoal_volume1.tsv"), metadata.join("\t") + "\n");
}
