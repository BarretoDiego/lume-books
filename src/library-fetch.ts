import { access, ensureOwner, remembered } from "./access";
import {
  deviceAll,
  deviceGet,
  deviceWrite,
  deviceChanged,
  type PendingChange,
} from "./device-store";
const readRoute = (path: string) =>
  path === "/api/catalog" || /^\/api\/reader\/books\//.test(path);
const cacheKey = (url: string) => {
  const u = new URL(url, location.href);
  u.searchParams.delete("fileKey");
  return u.pathname + u.search;
};
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
async function saved(url: string) {
  return (
    await deviceGet<{ key: string; data: any }>("responses", cacheKey(url))
  )?.data;
}
async function cache(url: string, data: unknown) {
  await deviceWrite("responses", { key: cacheKey(url), data });
}
function applyChange(data: any, change: PendingChange) {
  const body = change.body;
  if (change.entity.startsWith("/api/books/")) {
    const id = change.entity.split("/").at(-1);
    return {
      ...data,
      books: data.books.map((b: any) =>
        b.id === id
          ? {
              ...b,
              ...body,
              manualStatus: body.status,
              status:
                body.status &&
                ["owned", "reading", "read"].includes(body.status)
                  ? body.status
                  : b.filePresent
                    ? "downloaded"
                    : "pending",
            }
          : b,
      ),
    };
  }
  if (change.entity === "/api/reader/settings")
    return {
      ...data,
      settings: {
        ...data.settings,
        ...Object.fromEntries(
          Object.entries(body).filter(
            ([k]) => !["expectedUpdatedAt", "clientMutationId"].includes(k),
          ),
        ),
      },
    };
  const reading = { ...data.reading };
  if (body.type === "position") reading.position = body.value;
  else if (body.type === "remove")
    reading.annotations = (reading.annotations || []).filter(
      (a: any) => a.id !== body.id,
    );
  else if (body.type === "upsert")
    reading.annotations = [
      ...(reading.annotations || []).filter((a: any) => a.id !== body.value.id),
      body.value,
    ];
  return { ...data, reading };
}
async function overlay(url: string, data: any) {
  const key = cacheKey(url);
  for (const change of (await deviceAll<PendingChange>("changes")).sort(
    (a, b) => a.createdAt - b.createdAt,
  ))
    if (
      (key === "/api/catalog" && change.entity.startsWith("/api/books/")) ||
      change.entity === key ||
      (key.startsWith("/api/reader/books/") &&
        change.entity === "/api/reader/settings")
    )
      data = applyChange(data, change);
  return data;
}
async function optimistic(change: PendingChange, result?: any) {
  const url = change.entity.startsWith("/api/books/")
    ? "/api/catalog"
    : change.entity;
  const data = await saved(url);
  if (data) {
    let next = applyChange(data, change);
    if (result?.progress)
      next.books = next.books.map((b: any) =>
        b.id === change.entity.split("/").at(-1)
          ? {
              ...b,
              updatedAt: result.progress.updatedAt,
              notes: result.progress.notes,
            }
          : b,
      );
    if (result?.reading) next.reading = result.reading;
    if (result?.shared) next.shared = result.shared;
    await cache(url, next);
  }
  if (change.entity === "/api/reader/settings")
    for (const record of await deviceAll<{ key: string; data: any }>(
      "responses",
    ))
      if (record.key.startsWith("/api/reader/books/"))
        await cache(record.key, {
          ...applyChange(record.data, change),
          ...(result ? { settingsUpdatedAt: result.savedAt } : {}),
        });
}
async function revision(entity: string) {
  if (entity.startsWith("/api/books/"))
    return (
      (await saved("/api/catalog"))?.books.find(
        (b: any) => b.id === entity.split("/").at(-1),
      )?.updatedAt ?? null
    );
  if (entity === "/api/reader/settings") {
    const rows = await deviceAll<{ key: string; data: any }>("responses");
    return (
      rows.find((r) => r.key.startsWith("/api/reader/books/"))?.data
        .settingsUpdatedAt ?? null
    );
  }
  return (await saved(entity))?.reading?.updatedAt ?? null;
}
async function sendChange(change: PendingChange) {
  const pending = await deviceGet<PendingChange>("changes", change.id);
  if (
    !pending ||
    pending.body.clientMutationId !== change.body.clientMutationId
  )
    return response({ queued: true, savedAt: new Date().toISOString() }, 202);
  const r = await fetch(change.url, {
    method: change.method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change.body),
    signal: AbortSignal.timeout(10000),
  });
  const result = await r
    .clone()
    .json()
    .catch(() => ({}));
  if (r.status === 409) {
    change.conflict = { current: result.current, message: result.error };
    await deviceWrite("changes", change);
    deviceChanged();
    return response(
      { savedAt: new Date().toISOString(), queued: true, conflict: true },
      202,
    );
  }
  if (!r.ok) {
    if (r.status >= 500) return null;
    return r;
  }
  await optimistic(change, result);
  const current = await deviceGet<PendingChange>("changes", change.id);
  if (current?.body.clientMutationId === change.body.clientMutationId)
    await deviceWrite("changes", change.id, true);
  const nextRevision =
    result.progress?.updatedAt || result.reading?.updatedAt || result.savedAt;
  for (const pending of await deviceAll<PendingChange>("changes"))
    if (
      pending.entity === change.entity &&
      !pending.conflict &&
      pending.body.expectedUpdatedAt === change.body.expectedUpdatedAt
    ) {
      pending.body.expectedUpdatedAt = nextRevision;
      if (
        result.shared &&
        pending.body.expectedSharedTimestamp ===
          change.body.expectedSharedTimestamp
      )
        pending.body.expectedSharedTimestamp = result.shared.timestamp;
      await deviceWrite("changes", pending);
    }
  deviceChanged();
  return r;
}
const deliveries = new Map<string, Promise<Response | null>>();
async function deliver(change: PendingChange) {
  const id = change.body.clientMutationId;
  let pending = deliveries.get(id);
  if (!pending) {
    pending = sendChange(change).finally(() => {
      deliveries.delete(id);
    });
    deliveries.set(id, pending);
  }
  const result = await pending;
  return result?.clone() ?? null;
}
let flushing: Promise<void> | null = null;
export async function flushChanges() {
  if (flushing) return flushing;
  return (flushing = (async () => {
    if (!navigator.onLine || !(await access()).canWrite) return;
    for (const change of (await deviceAll<PendingChange>("changes")).sort(
      (a, b) => a.createdAt - b.createdAt,
    )) {
      if (change.conflict) continue;
      try {
        const r = await deliver(change);
        if (!r || !r.ok) break;
      } catch {
        break;
      }
    }
    window.dispatchEvent(new Event("biblioteca:data"));
  })()
    .catch(() => {
      deviceChanged();
    })
    .finally(() => {
      flushing = null;
    }));
}
export async function resolveChange(change: PendingChange, keepLocal: boolean) {
  if (keepLocal) {
    await ensureOwner();
    change.body.expectedUpdatedAt = change.conflict?.current?.updatedAt ?? null;
    if (change.entity.startsWith("/api/reader/books/")) {
      const r = await fetch(change.entity);
      if (!r.ok) throw Error("Conecte-se para revisar o progresso.");
      const current = await r.json();
      change.body.expectedUpdatedAt = current.reading?.updatedAt ?? null;
      if (Object.hasOwn(change.body, "expectedSharedTimestamp"))
        change.body.expectedSharedTimestamp = current.shared?.timestamp ?? null;
    }
    change.body.clientMutationId = crypto.randomUUID();
    delete change.conflict;
    await deviceWrite("changes", change);
  } else {
    await deviceWrite("changes", change.id, true);
    const url = change.entity.startsWith("/api/books/")
      ? "/api/catalog"
      : change.entity;
    try {
      const r = await fetch(url);
      if (r.ok) await cache(url, await r.json());
    } catch {}
  }
  deviceChanged();
  await flushChanges();
  window.dispatchEvent(new Event("biblioteca:data"));
}
export async function libraryFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method || "GET").toUpperCase(),
    pathname = new URL(url, location.href).pathname;
  if (method === "GET") {
    if (!readRoute(pathname)) return fetch(url, init);
    try {
      if (!navigator.onLine) throw Error("offline");
      const r = await fetch(url, {
        ...init,
        signal: init.signal || AbortSignal.timeout(8000),
      });
      if (r.status >= 500)
        throw Error("A biblioteca está temporariamente indisponível.");
      if (!r.ok) return r;
      const data = await r.json();
      try {
        await cache(url, data);
        return response(await overlay(url, data));
      } catch {
        return response(data);
      }
    } catch (error) {
      const data = await saved(url);
      if (data) return response(await overlay(url, data));
      throw error;
    }
  }
  const queuedRoute =
    method === "PATCH" &&
    (pathname === "/api/reader/settings" ||
      /^\/api\/(?:books|reader\/books)\//.test(pathname));
  const baseEntity = cacheKey(url);
  const originRevision = queuedRoute ? await revision(baseEntity) : null;
  const originShared =
    queuedRoute && pathname.startsWith("/api/reader/books/")
      ? ((await saved(baseEntity))?.shared?.timestamp ?? null)
      : null;
  await ensureOwner();
  if (!queuedRoute) {
    if (!navigator.onLine)
      throw Error(
        "Esta ação precisa de conexão. A leitura e o acompanhamento continuam disponíveis offline.",
      );
    return fetch(url, init);
  }
  const entity = cacheKey(url),
    body = JSON.parse(String(init.body || "{}"));
  const key =
    entity +
    (pathname.startsWith("/api/reader/books/")
      ? "|" +
        (["upsert", "remove"].includes(body.type)
          ? "annotation:" + (body.id || body.value?.id)
          : body.type)
      : "");
  const previous = (await deviceAll<PendingChange>("changes")).find(
    (c) => c.key === key,
  );
  if (pathname.startsWith("/api/reader/books/") && body.type === "position")
    body.share = Boolean(body.share || previous?.body.share);
  if (
    pathname.startsWith("/api/reader/books/") &&
    body.type === "position" &&
    body.share === true
  )
    body.expectedSharedTimestamp =
      previous && Object.hasOwn(previous.body, "expectedSharedTimestamp")
        ? previous.body.expectedSharedTimestamp
        : originShared;
  const change: PendingChange = {
    id: previous?.id || crypto.randomUUID(),
    key,
    entity,
    url,
    method,
    createdAt: previous?.createdAt || Date.now(),
    body: {
      ...previous?.body,
      ...body,
      expectedUpdatedAt: previous
        ? previous.body.expectedUpdatedAt
        : Object.hasOwn(body, "expectedUpdatedAt")
          ? body.expectedUpdatedAt
          : originRevision,
      clientMutationId: crypto.randomUUID(),
    },
    ...(previous?.conflict ? { conflict: previous.conflict } : {}),
  };
  const prior =
    change.entity === "/api/reader/settings"
      ? (await deviceAll<{ key: string; data: any }>("responses")).filter((r) =>
          r.key.startsWith("/api/reader/books/"),
        )
      : [
          await deviceGet<{ key: string; data: any }>(
            "responses",
            change.entity.startsWith("/api/books/")
              ? "/api/catalog"
              : change.entity,
          ),
        ].filter((r): r is { key: string; data: any } => Boolean(r));
  const rollback = async () => {
    const current = await deviceGet<PendingChange>("changes", change.id);
    if (current?.body.clientMutationId !== change.body.clientMutationId) return;
    if (previous) await deviceWrite("changes", previous);
    else await deviceWrite("changes", change.id, true);
    for (const snapshot of prior) {
      try {
        const r = await fetch(snapshot.key);
        if (r.ok) {
          await cache(snapshot.key, await r.json());
          continue;
        }
      } catch {}
      await cache(snapshot.key, snapshot.data);
    }
    deviceChanged();
  };
  // Durable before sending: a closed tab or an interrupted response cannot lose intent.
  await deviceWrite("changes", change);
  await optimistic(change);
  deviceChanged();
  if (navigator.onLine && !change.conflict) {
    try {
      let r = await deliver(change);
      if (
        r &&
        (r.status === 401 || r.status === 403) &&
        !(await access(true)).canWrite
      ) {
        await ensureOwner();
        r = await deliver(change);
      }
      if (r) {
        if (!r.ok && r.status < 500) {
          await rollback();
        }
        return r;
      }
    } catch (error) {
      if ((error as Error).message.includes("cancelada")) {
        await rollback();
        throw error;
      }
    }
  }
  if (!remembered() && !(await access()).canWrite)
    throw Error("Confirme a senha neste aparelho antes de salvar offline.");
  return response({ savedAt: new Date().toISOString(), queued: true }, 202);
}
