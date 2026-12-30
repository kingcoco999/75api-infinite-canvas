import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import type { FsStorage } from "../storage/fs-storage.js";

export function publicChannels(channels: ModelChannel[]): ModelChannel[] {
    if (process.env.CANVAS75_CATALOG_SESSION) {
        channels = channels.filter(c => c.id === "local-75api" && c.baseUrl === "http://127.0.0.1:17575/v1")
            .map(c => ({ ...c, groups: c.groups.filter(g => g.id === "local-75api-models") }));
    }
    return channels.map((channel) => ({ ...channel, groups: channel.groups.map((group) => ({ ...group, apiKey: "", hasApiKey: Boolean(group.apiKey) })) }));
}

export async function saveChannels(storage: FsStorage, channels: ModelChannel[], clientId: string) {
    const previous = await storage.read<ModelChannel[]>("privateChannels", "channels");
    if (process.env.CANVAS75_CATALOG_SESSION) {
        const primary = channels[0], group = primary?.groups[0];
        if (channels.length !== 1 || primary?.id !== "local-75api" || primary.baseUrl !== "http://127.0.0.1:17575/v1" ||
            primary.groups.length !== 1 || group?.id !== "local-75api-models" || !group.apiKey) throw new StorageError("STORAGE_INVALID");
        // Keep old custom connections on disk, outside the managed desktop catalog.
        const prior = previous?.value ?? [];
        const others = prior.find(c => c.id === primary.id)?.groups.filter(g => g.id !== group.id) ?? [];
        channels = [{ ...primary, groups: [group, ...others] }, ...prior.filter(c => c.id !== primary.id)];
    }
    const value = channels.map((channel) => ({ ...channel, groups: channel.groups.map((group) => {
        const saved = previous?.value?.find((item) => item.id === channel.id)?.groups.find((item) => item.id === group.id);
        if (!group.apiKey && group.hasApiKey && !saved?.apiKey) throw new StorageError("STORAGE_INVALID");
        return { ...group, apiKey: group.apiKey || (group.hasApiKey ? saved!.apiKey : ""), hasApiKey: undefined };
    }) }));
    await storage.save("privateChannels", "channels", value, clientId);
    return { channels: publicChannels(value) };
}

export async function findChannelGroup(storage: FsStorage, groupId: string) {
    const record = await storage.read<ModelChannel[]>("privateChannels", "channels");
    for (const channel of record?.value ?? []) {
        if (process.env.CANVAS75_CATALOG_SESSION && (groupId !== "local-75api-models" || channel.id !== "local-75api" ||
            channel.baseUrl !== "http://127.0.0.1:17575/v1")) continue;
        const group = channel.groups.find((item) => item.id === groupId);
        if (group) return { channel, group };
    }
    throw new Error("MODEL_CONFIG_MISSING");
}
