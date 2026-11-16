import type { Book } from "./types";
import {
  deviceWrite,
  deviceChanged,
  type DeviceDownload,
} from "./device-store";
import { libraryFetch } from "./library-fetch";
export const bookCache = "biblioteca-books-v1";
export const bookCoverCache = "biblioteca-book-covers-v1";
export const deviceBookKey = (book: Book, index: number) =>
  `${book.id}:${index}:${book.files[index]?.sha256 || book.files[index]?.bytes}`;
export async function downloadBook(
  book: Book,
  index: number,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
) {
  if (!("caches" in window))
    throw Error("Este navegador não oferece armazenamento offline.");
  if (!("serviceWorker" in navigator))
    throw Error(
      "Este navegador não oferece a instalação da biblioteca offline.",
    );
  if (!navigator.serviceWorker.controller)
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) =>
        setTimeout(
          () =>
            reject(
              Error(
                "O aplicativo ainda está preparando a leitura offline. Tente novamente em alguns segundos.",
              ),
            ),
          15000,
        ),
      ),
    ]);
  const file = book.files[index];
  const url = new URL(`/api/files/${book.id}`, location.origin);
  url.searchParams.set("index", String(index));
  url.searchParams.set("v", file.sha256 || String(file.bytes));
  const r = await fetch(url, { signal });
  if (!r.ok || !r.body)
    throw Error("Não foi possível baixar este arquivo. Tente novamente.");
  const expected = Number(r.headers.get("Content-Length")) || file.bytes;
  if (file.bytes && expected !== file.bytes)
    throw Error(
      "O arquivo foi atualizado. Atualize a estante antes de baixá-lo.",
    );
  let bytes = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      onProgress(
        expected ? Math.min(99, Math.floor((bytes / expected) * 100)) : 0,
      );
      controller.enqueue(chunk);
    },
    flush() {
      if (expected && bytes !== expected)
        throw Error("O download ficou incompleto. Tente novamente.");
    },
  });
  const storage = await caches.open(bookCache);
  await storage.put(
    url.href,
    new Response(r.body.pipeThrough(counter), {
      headers: r.headers,
      status: 200,
    }),
  );
  try {
    if (file.sha256 && bytes <= 32 * 1024 * 1024) {
      const downloaded = await storage.match(url.href);
      const hash = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            await downloaded!.arrayBuffer(),
          ),
        ),
      )
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      if (hash !== file.sha256) {
        await storage.delete(url.href);
        throw Error(
          "O arquivo não passou na verificação. Tente baixar novamente.",
        );
      }
    }
    await libraryFetch("/api/catalog");
    if (file.format === "EPUB") {
      const packet = await libraryFetch(
        `/api/reader/books/${book.id}?index=${index}`,
      );
      if (!packet.ok)
        throw Error(
          "O livro baixou, mas os dados do leitor ainda não estão prontos. Tente novamente.",
        );
    }
    if (book.cover?.url)
      try {
        const cover = await fetch(book.cover.url);
        if (cover.ok)
          await (await caches.open(bookCoverCache)).put(book.cover.url, cover);
      } catch {}
    const record: DeviceDownload = {
      key: deviceBookKey(book, index),
      bookId: book.id,
      index,
      title: book.title,
      format: file.format,
      bytes,
      url: url.href,
      savedAt: new Date().toISOString(),
    };
    await deviceWrite("downloads", record);
    onProgress(100);
    deviceChanged();
    void navigator.storage?.persist?.().catch(() => false);
  } catch (error) {
    await storage.delete(url.href);
    throw error;
  }
}
export async function removeDownload(record: DeviceDownload) {
  await (await caches.open(bookCache)).delete(record.url);
  await deviceWrite("downloads", record.key, true);
  deviceChanged();
}
