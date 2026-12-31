import { useLayoutEffect } from "react";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";
import type { Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { getPluginErrorMessage, PluginError } from "@infinite-canvas/shared/plugins";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { bindHostActions } from "@workbench/lib/canvas/host-actions";
import { prepareCanvasMediaFiles } from "@workbench/lib/canvas/media-import";
import { registerChangedCanvasAssets } from "@workbench/lib/canvas/register-canvas-asset";
import { storage } from "@workbench/services/storage/runtime";

const assetPickerId = "canvas-add-assets";
type AssetPickerWindow = Window & {
    showOpenFilePicker?: (options: {
        id: string;
        multiple: boolean;
        startIn?: FileSystemFileHandle;
        types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<FileSystemFileHandle[]>;
};

export function registerMediaPicker(session: CanvasSession, reportError: (message: string) => void, getPosition: () => Position) {
    const active = new Set<() => void>();
    let pending: (() => void) | undefined;
    const picker = (window as AssetPickerWindow).showOpenFilePicker?.bind(window);
    // Restore the location before the click so the native picker keeps the user gesture.
    // A file handle used as startIn points to its parent folder. No file contents are stored here.
    let lastAsset: FileSystemFileHandle | undefined;
    if (picker) void storage.preferences.getItem<FileSystemFileHandle>(assetPickerId).then(handle => {
        if (handle?.kind === "file" && !session.signal.aborted) lastAsset ??= handle;
    }).catch(() => {});
    const dispose = bindHostActions(session, {
        canvasOpenMediaPicker: ({ nodeId, position = getPosition(), rememberFolder }, context) => {
            pending?.();
            const controller = new AbortController();
            const signal = AbortSignal.any([context.signal, session.signal, controller.signal]);
            const scope = Object.freeze({ ...context.scope, signal });
            signal.throwIfAborted();
            const input = document.createElement("input");
            input.type = "file";
            input.multiple = true;
            input.accept = rememberFolder ? "image/*,video/*,audio/*" : "image/*,video/*,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav";
            input.hidden = true;
            const removeInput = () => {
                input.removeEventListener("change", selectInput);
                input.removeEventListener("cancel", cancel);
                input.remove();
            };
            const release = () => {
                removeInput();
                unsubscribe();
                signal.removeEventListener("abort", release);
                active.delete(cancel);
                if (pending === cancel) pending = undefined;
            };
            const cancel = () => { controller.abort(new PluginError("PLUGIN_SCOPE_CLOSED")); };
            const selectInput = () => select(Array.from(input.files ?? []));
            const select = (rawFiles: File[]) => {
                if (pending !== cancel || signal.aborted) return;
                if (!rawFiles.length) { cancel(); return; }
                const { files, skippedCount } = prepareCanvasMediaFiles(rawFiles);
                if (!files.length) {
                    toast.warning("仅支持导入图片、视频或音频文件", workbenchMessageOptions.warning);
                    release();
                    return;
                }
                if (skippedCount > 0) toast.warning(`已跳过 ${skippedCount} 个不支持的文件`, workbenchMessageOptions.warning);
                pending = undefined;
                removeInput();
                const before = session.getSnapshot().nodes;
                void executeCommand(canvasImportMedia, { nodeId, position, files }, { scope, session }).then((snapshot) => {
                    if (!signal.aborted) registerChangedCanvasAssets(before, snapshot.nodes);
                }).catch((error) => {
                    if (!signal.aborted) {
                        console.error("[canvas] media picker import", nodeId, error);
                        reportError(getPluginErrorMessage(error));
                    }
                }).finally(release);
            };
            const unsubscribe = session.subscribe(() => {
                if (nodeId !== undefined && !session.getSnapshot().nodes.some((node) => node.id === nodeId)) controller.abort(new PluginError("PLUGIN_NOT_FOUND"));
            });
            signal.addEventListener("abort", release, { once: true });
            input.addEventListener("change", selectInput);
            input.addEventListener("cancel", cancel);
            active.add(cancel);
            pending = cancel;
            const openInput = () => {
                try {
                    document.body.append(input);
                    input.click();
                } catch (error) {
                    cancel();
                    throw error;
                }
            };
            if (!rememberFolder || !picker) return openInput();
            void picker({
                id: assetPickerId, multiple: true, startIn: lastAsset,
                types: [{ description: "图片、视频和音频", accept: {
                    "image/*": [".jpg", ".jpeg", ".jfif", ".png", ".webp", ".gif", ".bmp", ".svg", ".avif"],
                    "video/*": [".mp4", ".mov", ".webm", ".m4v"],
                    "audio/*": [".mp3", ".wav", ".ogg", ".m4a", ".weba"],
                } }],
            }).then(async handles => {
                if (signal.aborted || pending !== cancel) return;
                if (!handles.length) return cancel();
                const files = await Promise.all(handles.map(handle => handle.getFile()));
                if (signal.aborted || pending !== cancel) return;
                lastAsset = handles[0];
                void storage.preferences.setItem(assetPickerId, lastAsset).catch(() => {});
                select(files);
            }, error => {
                if (signal.aborted || pending !== cancel) return;
                if (error?.name === "AbortError") return cancel();
                // Some embedded browsers expose the API but block the picker.
                openInput();
            }).catch(() => {
                if (signal.aborted) return;
                cancel();
                reportError("无法读取所选资产，请确认文件仍可访问。");
            });
        },
    });
    return () => { dispose(); for (const cancel of active) cancel(); };
}

export function useMediaPicker(session: CanvasSession, getPosition: (() => Position) | undefined) {
    useLayoutEffect(() => {
        if (!getPosition) return;
        return registerMediaPicker(session, (text) => { toast.error(text, workbenchMessageOptions.error); }, getPosition);
    }, [session, getPosition]);
}
