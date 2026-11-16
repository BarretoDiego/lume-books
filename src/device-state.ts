import { useSyncExternalStore } from "react";
import {
  deviceAll,
  type DeviceDownload,
  type PendingChange,
} from "./device-store";
let state = {
  downloads: [] as DeviceDownload[],
  changes: [] as PendingChange[],
  online: navigator.onLine,
  error: "",
};
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());
export async function refreshDevice() {
  try {
    const [downloads, changes] = await Promise.all([
      deviceAll<DeviceDownload>("downloads"),
      deviceAll<PendingChange>("changes"),
    ]);
    state = { ...state, downloads, changes, online: navigator.onLine };
    notify();
  } catch {
    state = {
      ...state,
      error:
        "Este navegador não permitiu guardar dados no aparelho. A leitura online continua disponível.",
    };
    notify();
  }
}
export function deviceError(error: string) {
  state = { ...state, error };
  notify();
}
window.addEventListener("biblioteca:device", () => void refreshDevice());
for (const event of ["online", "offline"])
  window.addEventListener(event, () => {
    state = { ...state, online: navigator.onLine };
    notify();
  });
void refreshDevice();
export const useDeviceState = () =>
  useSyncExternalStore(
    (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    () => state,
  );
