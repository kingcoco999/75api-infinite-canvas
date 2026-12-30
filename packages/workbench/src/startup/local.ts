import "./random-uuid";
import { initializePlugins } from "../services/plugins/runtime";
import { createHttpStorage } from "../services/storage/http";
import { initializeStorage } from "../services/storage/runtime";
import { initializeChannels } from "../services/channels/runtime";
import { createHttpChannels } from "../services/channels/http";
import { initializeModels } from "../services/api/models/runtime";
import { initializeNetwork } from "../services/network/runtime";
import { createLocalNetwork } from "../services/network/local";
import { initializeWorkspaceConfig } from "../services/workspace-config/runtime";
import { createHttpWorkspaceConfig } from "../services/workspace-config/http";
import { loadWorkspaceConfig } from "../stores/use-workspace-config-store";
import { initializeStorageInspection } from "../services/storage-inspection/runtime";
import { createHttpStorageInspection } from "../services/storage-inspection/http";

export async function startLocal() {
    const response = await fetch("/api/storage/projects");
    if (!response.ok) throw new Error("WORKSPACE_UNAVAILABLE");
    const storage = createHttpStorage();
    initializeStorage(storage);
    initializeStorageInspection(createHttpStorageInspection());
    initializeWorkspaceConfig(createHttpWorkspaceConfig());
    await loadWorkspaceConfig();
    initializeNetwork(createLocalNetwork(location.origin));
    initializeChannels(createHttpChannels());
    const { loadChannelConfig, refreshManagedChannels } = await import("../stores/use-config-store");
    const initial = loadChannelConfig();
    if (window.canvas75) {
        // Subscribe during startup and serialize reads. A change during a read
        // schedules one more pass so an older response cannot replace a newer one.
        let pending = false, running = false;
        let retry: number | undefined;
        const refresh = async () => {
            pending = true;
            if (running) return;
            running = true;
            clearTimeout(retry);
            try {
                await initial;
                while (pending) {
                    pending = false;
                    await refreshManagedChannels();
                }
            } catch {
                retry = window.setTimeout(refresh, 2500);
            } finally {
                running = false;
            }
        };
        const unsubscribe = window.canvas75.onChange(topic => {
            if (topic === "profile") void refresh();
        });
        window.addEventListener("focus", refresh);
        window.addEventListener("pagehide", () => {
            unsubscribe();
            clearTimeout(retry);
            window.removeEventListener("focus", refresh);
        }, { once: true });
    }
    await initial;
    const { createHttpModels } = await import("../services/api/models/http");
    initializeModels(createHttpModels());
    const { createHttpPlugins } = await import("../services/plugins/http");
    initializePlugins(createHttpPlugins());
}
