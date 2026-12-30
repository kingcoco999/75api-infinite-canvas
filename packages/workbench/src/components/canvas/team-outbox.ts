import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { captureTeamSnapshot } from "./team-snapshot";
import type { Device } from "./team-service";

// Only persist project IDs and revision markers. Build previews from the latest
// saved canvas after reconnect, scoped to the original device activation.
const prefix = "canvas75.pending.";
const foreground = new Map<string, AbortController>();
const background = new Map<string, AbortController>();
export function isSharing(id: string) { return foreground.has(id); }
function key(owner: string, id: string) { return prefix + owner + "." + id; }
export function markPending(owner: string, id: string) {
    const revision = crypto.randomUUID();
    try { localStorage.setItem(key(owner, id), revision); } catch { /* Storage may be full. */ }
    return revision;
}
export function confirmPending(owner: string, id: string, revision: string) {
    const name = key(owner, id);
    if (localStorage.getItem(name) === revision) localStorage.removeItem(name);
}
export function clearPending() {
    for (const name of Object.keys(localStorage)) if (name.startsWith(prefix)) localStorage.removeItem(name);
    for (const controller of background.values()) controller.abort();
}
export function beginSharing(id: string, controller: AbortController) {
    background.get(id)?.abort();
    foreground.set(id, controller);
    controller.signal.addEventListener("abort", () => {
        if (foreground.get(id) === controller) foreground.delete(id);
    }, { once: true });
}
export async function flushPending(link: Device, signal: AbortSignal) {
    const scope = key(link.owner, "");
    for (const name of Object.keys(localStorage)) {
        if (signal.aborted || localStorage.getItem("canvas75.sharing.paused") === "1") return;
        if (!name.startsWith(scope)) continue;
        const id = name.slice(scope.length);
        const revision = localStorage.getItem(name);
        if (!revision || foreground.has(id) || background.has(id)) continue;
        const store = useCanvasStore.getState();
        if (!store.hydrated || store.loadError) return;
        if (store.saveStatus[id] && store.saveStatus[id] !== "saved") continue;
        const project = store.openProject(id);
        if (!project) { confirmPending(link.owner, id, revision); continue; }
        const controller = new AbortController();
        const stop = AbortSignal.any([signal, controller.signal]);
        background.set(id, controller);
        try {
            const snapshot = await captureTeamSnapshot(project, link.device, false, stop);
            if (stop.aborted || localStorage.getItem(name) !== revision) continue;
            await link.publish(id, snapshot, stop);
            if (!stop.aborted) confirmPending(link.owner, id, revision);
        } catch { /* Retain the marker on failure or interruption. */ }
        finally { background.delete(id); }
    }
}
