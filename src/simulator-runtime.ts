import manifest from "../server/simulator-runtime.json";
export const simulatorBuilds = manifest.builds;
export type SimulatorBuild = (typeof simulatorBuilds)[number];
export type CardEntry = {
  name: string;
  path: string;
  directory: boolean;
  bytes: number;
};
const prefix = "/simulator-assets/";
const cacheName = "biblioteca-simulator-runtime-v1";
const safePath = (value: string) => {
  const parts = value.split("/").filter(Boolean);
  if (parts.some((p) => p === "." || p === ".." || /[\x00-\x1f\\]/.test(p)))
    throw Error("Caminho inválido no cartão virtual.");
  return parts.join("/");
};
const digest = async (bytes: Uint8Array) =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as BufferSource),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
async function asset(file: (typeof manifest.files)[number]) {
  const url = prefix + file.path;
  const cache = await caches.open(cacheName);
  let response = await cache.match(url);
  if (!response) {
    response = await fetch(url, { cache: "no-store" });
    if (!response.ok)
      throw Error(
        "Não foi possível carregar o simulador. Confira a conexão e tente novamente.",
      );
  }
  const bytes = new Uint8Array(await response.clone().arrayBuffer());
  if (bytes.length !== file.bytes || (await digest(bytes)) !== file.sha256) {
    await cache.delete(url);
    throw Error(
      "Um arquivo do simulador não passou na conferência. Recarregue com internet para tentar novamente.",
    );
  }
  await cache.put(url, response);
  return bytes;
}
export class ReaderSimulator {
  module: any;
  ready = false;
  root: string;
  build: SimulatorBuild;
  private saving: Promise<void> | null = null;
  private unlock: (() => void) | null = null;
  constructor(
    build: SimulatorBuild,
    private notify: (text: string) => void,
    private changed: () => void,
  ) {
    this.build = build;
    this.root = "/cards/biblioteca/" + build.id + "/fs_";
  }
  async boot(canvas: HTMLCanvasElement, battery: number, usb: boolean) {
    if (!window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined")
      throw Error(
        "O navegador ainda não liberou a memória do simulador. Recarregue a página; use uma versão atual de Chrome, Edge, Firefox ou Safari em uma aba normal.",
      );
    this.notify("Carregando e conferindo o firmware…");
    const needed = manifest.files.filter(
      (f) =>
        f.path.startsWith(this.build.id + "/") ||
        f.path.startsWith("frames/") ||
        f.path === "LICENSE-simulator.txt" ||
        f.path === "CREDITS.md",
    );
    const loaded = new Map(
      await Promise.all(
        needed.map(async (f) => [f.path, await asset(f)] as const),
      ),
    );
    if (navigator.locks)
      await new Promise<void>((resolve, reject) => {
        void navigator.locks
          .request(
            "biblioteca-simulador-" + this.build.id,
            { ifAvailable: true },
            async (lock) => {
              if (!lock) {
                reject(
                  Error(
                    "Este cartão virtual já está aberto em outra aba. Feche a outra sessão desta versão antes de continuar.",
                  ),
                );
                return;
              }
              resolve();
              await new Promise<void>((release) => {
                this.unlock = release;
              });
            },
          )
          .catch(reject);
      });
    const self = this;
    const initialized = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () =>
          reject(
            Error(
              "A inicialização demorou demais. Feche outras abas e tente reiniciar o simulador.",
            ),
          ),
        45000,
      );
      const fail = (why: unknown) => {
        clearTimeout(timeout);
        this.ready = false;
        this.notify("O simulador parou. Reinicie para tentar novamente.");
        this.changed();
        reject(Error("O simulador parou: " + String(why).slice(0, 200)));
      };
      this.module = {
        canvas,
        wasmBinary: loaded.get(this.build.id + "/sim.wasm"),
        locateFile: (p: string) => prefix + this.build.id + "/" + p,
        mainScriptUrlOrBlob:
          location.origin + prefix + this.build.id + "/sim.js",
        print: (t: string) => {
          console.debug("[X4 Pro]", t);
        },
        printErr: (t: string) => console.debug("[X4 Pro]", t),
        setStatus: (t: string) => {
          if (!self.ready && t) self.notify("Inicializando o X4 Pro…");
        },
        onAbort: fail,
        onExit: () => {
          this.ready = false;
          this.notify(
            "O leitor virtual foi desligado. Use Reiniciar para ligá-lo de novo.",
          );
          this.changed();
        },
        onRuntimeInitialized: () => {
          clearTimeout(timeout);
          this.ready = true;
          this.notify("Simulador ligado. Toque na tela ou use os controles.");
          this.changed();
          resolve();
        },
        preRun: [
          () => {
            const M = this.module,
              FS = M.FS;
            M.ENV.VARAGH_SIM_BATTERY = String(battery);
            M.ENV.VARAGH_SIM_USB = usb ? "1" : "0";
            M.ENV.SDL_EMSCRIPTEN_KEYBOARD_ELEMENT = "#canvas";
            M.ENV.CROSSPOINT_SIM_FRAME = "/frame/x4-pro";
            const restart = sessionStorage.getItem("simRestartEnv");
            sessionStorage.removeItem("simRestartEnv");
            if (restart)
              for (const line of restart.split("\n")) {
                const i = line.indexOf("=");
                if (i > 0) M.ENV[line.slice(0, i)] = line.slice(i + 1);
              }
            FS.mkdirTree(this.root);
            FS.mount(M.IDBFS, { autoPersist: true }, this.root);
            FS.chdir(this.root.slice(0, -4));
            FS.mkdirTree("/frame");
            for (const ext of [".png", ".keys"])
              FS.writeFile(
                "/frame/x4-pro" + ext,
                loaded.get("frames/x4-pro" + ext),
              );
            M.addRunDependency("biblioteca-sd");
            FS.syncfs(true, (error: unknown) => {
              if (error) {
                fail("O navegador não permitiu abrir o cartão virtual.");
                return;
              }
              FS.mkdirTree(this.root + "/books");
              FS.mkdirTree(this.root + "/.crosspoint");
              const settings =
                this.root +
                "/.crosspoint/" +
                (this.build.name === "CrossInk"
                  ? "crossink-settings.json"
                  : "settings.json");
              if (!FS.analyzePath(settings).exists)
                FS.writeFile(settings, JSON.stringify({ language: "PT" }));
              const opds = this.root + "/.crosspoint/opds.json";
              if (!FS.analyzePath(opds).exists)
                FS.writeFile(
                  opds,
                  JSON.stringify({
                    servers: [
                      {
                        name: "Minha biblioteca",
                        url: location.origin + "/opds/epub",
                        username: "",
                        password: "",
                        filenameFormat: "author_title",
                      },
                    ],
                  }),
                );
              M.removeRunDependency("biblioteca-sd");
            });
          },
        ],
      };
      (window as any).Module = this.module;
      const context = canvas.getContext.bind(canvas);
      canvas.getContext = ((type: string, attrs: any) =>
        context(
          type as any,
          /webgl/.test(type)
            ? { ...attrs, preserveDrawingBuffer: true }
            : attrs,
        )) as typeof canvas.getContext;
      const script = document.createElement("script");
      script.src = prefix + this.build.id + "/sim.js";
      script.onerror = () => fail("Não foi possível carregar o programa.");
      document.body.appendChild(script);
    });
    try {
      await initialized;
    } catch (error) {
      this.unlock?.();
      throw error;
    }
  }
  private absolute(rel = "") {
    if (!this.ready) throw Error("Ligue o simulador primeiro.");
    return this.root + (rel ? "/" + safePath(rel) : "");
  }
  list(rel = ""): CardEntry[] {
    if (!this.ready) return [];
    const FS = this.module.FS,
      dir = this.absolute(rel);
    return FS.readdir(dir)
      .filter((n: string) => n !== "." && n !== "..")
      .map((name: string) => {
        const p = dir + "/" + name,
          s = FS.stat(p);
        return {
          name,
          path: safePath(rel + "/" + name),
          directory: FS.isDir(s.mode),
          bytes: s.size,
        };
      })
      .sort(
        (a: CardEntry, b: CardEntry) =>
          Number(b.directory) - Number(a.directory) ||
          a.name.localeCompare(b.name, "pt-BR"),
      );
  }
  read(rel: string): Uint8Array {
    return this.module.FS.readFile(this.absolute(rel));
  }
  exists(rel: string) {
    return this.module.FS.analyzePath(this.absolute(rel)).exists;
  }
  async write(rel: string, bytes: Uint8Array, replace = false) {
    if (bytes.length > 100 * 1024 * 1024)
      throw Error("Use arquivos de até 100 MB por vez no simulador.");
    const dest = this.absolute(rel),
      FS = this.module.FS;
    if (FS.analyzePath(dest).exists && !replace) return false;
    FS.mkdirTree(dest.slice(0, dest.lastIndexOf("/")));
    FS.writeFile(dest, bytes);
    await this.save();
    this.changed();
    return true;
  }
  async remove(rel: string) {
    const FS = this.module.FS,
      p = this.absolute(rel);
    if (FS.isDir(FS.stat(p).mode))
      throw Error("Abra a pasta e remova os arquivos individualmente.");
    FS.unlink(p);
    await this.save();
    this.changed();
  }
  async mkdir(rel: string) {
    this.module.FS.mkdirTree(this.absolute(rel));
    await this.save();
    this.changed();
  }
  save() {
    if (!this.ready) return Promise.resolve();
    return (this.saving ||= new Promise<void>((resolve, reject) =>
      this.module.FS.syncfs(false, (error: unknown) =>
        error
          ? reject(
              Error(
                "Não foi possível salvar o cartão no navegador. Exporte uma cópia.",
              ),
            )
          : resolve(),
      ),
    ).finally(() => {
      this.saving = null;
    }));
  }
  async exportCard() {
    await this.save();
    const files: { path: string; bytes: Uint8Array }[] = [];
    const walk = (rel: string) => {
      for (const f of this.list(rel)) {
        if (f.directory) walk(f.path);
        else files.push({ path: f.path, bytes: this.read(f.path) });
      }
    };
    walk("");
    return files;
  }
  key(key: string, type: "keydown" | "keyup") {
    const codes: Record<string, number> = {
      ArrowUp: 38,
      ArrowDown: 40,
      ArrowLeft: 37,
      ArrowRight: 39,
      Enter: 13,
      Escape: 27,
      h: 72,
      p: 80,
      s: 83,
    };
    const canvas = this.module?.canvas;
    if (!this.ready || !canvas) return;
    canvas.focus({ preventScroll: true });
    canvas.dispatchEvent(
      new KeyboardEvent(type, {
        key,
        code: key.length === 1 ? "Key" + key.toUpperCase() : key,
        keyCode: codes[key],
        which: codes[key],
        bubbles: true,
        cancelable: true,
      }),
    );
  }
}
