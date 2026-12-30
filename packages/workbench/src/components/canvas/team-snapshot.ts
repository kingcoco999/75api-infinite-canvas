import { z } from "zod";
import { createImageThumbnail } from "@workbench/lib/image-thumbnail";
import { blobToDataUrl, getImageBlob, readImagePreview } from "@workbench/services/image-storage";
import type { CanvasProject } from "@workbench/stores/canvas/use-canvas-store";

export const summarySchema = z.object({
    name: z.string(), title: z.string(), count: z.number().int().nonnegative(),
    missing: z.number().int().nonnegative(), prompts: z.boolean(), personal: z.boolean().optional(), revision:z.string().optional(),
});
export const snapshotSchema = z.object({
    summary: summarySchema,
    nodes: z.array(z.object({
        id: z.number().int().nonnegative(), kind: z.enum(["image", "video", "text", "audio", "group", "other"]),
        title: z.string(), x: z.number().finite(), y: z.number().finite(),
        width: z.number().finite().positive(), height: z.number().finite().positive(),
        text: z.string().optional(), prompt: z.string().optional(), uid: z.string().optional(),
        original: z.boolean().optional(), model:z.string().optional(), status:z.string().optional(), count:z.number().optional(),
        preview: z.string().regex(/^data:image\/(webp|png|jpeg);base64,[a-zA-Z0-9+/]+=*$/).optional(),
    })),
    links: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])),
});
export type TeamSnapshot = z.infer<typeof snapshotSchema>;

// Re-encode a local preview only. No original files, task payloads, remote URLs or plugin data.
async function previewFor(key: string | undefined, inline: string | undefined, video: boolean) {
    let source = key ? await readImagePreview(key) : undefined;
    if (!source && !video && key) source = await getImageBlob(key);
    if (!source && !video && inline && /^data:image\/(png|jpeg|webp|gif|avif);base64,/i.test(inline)) {
        source = await (await fetch(inline)).blob();
    }
    if (!source) return;
    const preview = await createImageThumbnail(source);
    if (preview) return blobToDataUrl(preview);
}

// Only resolve local raster assets referenced by the project. A large image or
// exhausted snapshot budget falls back to the existing thumbnail path.
async function primaryImage(key: string | undefined, inline: string | undefined, budget: number) {
    const limit=Math.min(4*1024*1024,budget);
    if (limit<=0) return;
    const blob=key ? await getImageBlob(key).catch(()=>undefined) : undefined;
    if(blob && blob.size<=limit && /^image\/(png|jpeg|webp)$/i.test(blob.type))return blobToDataUrl(blob);
    if(inline && inline.length<limit*4/3 && /^data:image\/(png|jpeg|webp);base64,/i.test(inline))return inline;
}

export async function captureTeamSnapshot(project: Pick<CanvasProject, "nodes" | "title" | "connections">, name: string, prompts: boolean, signal: AbortSignal, personal=false): Promise<TeamSnapshot> {
    let budget=24*1024*1024;
    const nodes: TeamSnapshot["nodes"] = [];
    const ids = new Map(project.nodes.map(({ id }, i) => [id, i]));
    let missing = 0;
    for (const [id, node] of project.nodes.entries()) {
        signal.throwIfAborted();
        const { type, metadata: meta } = node;
        const kind = type === "image" || type === "video" || type === "text" || type === "group" || type === "audio" ? type : "other";
        const item: TeamSnapshot["nodes"][number] = {
            id, kind, title: node.title, x: node.position.x, y: node.position.y, width: node.width, height: node.height,
        };
        if (personal) {
            item.uid=node.id;
            if(typeof meta?.model==="string")item.model=meta.model;
            if(typeof meta?.status==="string")item.status=meta.status;
            if(typeof meta?.count==="number")item.count=meta.count;
        }
        if (prompts && kind !== "other") {
            const value=[meta?.composerContent,meta?.prompt].find(v=>typeof v==="string" && v.trim());
            if(typeof value==="string")item.prompt=value;
        }
        if (kind === "text") {
            const primary = meta?.texts?.find(t => t.id === meta.primaryTextId);
            item.text = primary?.content || meta?.content || meta?.texts?.[0]?.content;
        }
        if (kind === "image" || kind === "video") {
            const primary = kind === "image" ? meta?.images?.find(image => image.id === meta.primaryImageId) : undefined;
            const image = primary ?? (kind === "image" && !meta?.storageKey && !meta?.content ? meta?.images?.[0] : undefined);
            const key=image?.storageKey ?? meta?.storageKey, inline=image?.content ?? meta?.content;
            if (personal && kind==="image") {
                const source=await primaryImage(key,inline,budget).catch(()=>undefined);
                if (source && /^data:image\/(webp|png|jpeg);base64,/i.test(source)) {
                    item.preview=source;
                    item.original=true;
                    budget-=Math.ceil(source.length*0.75);
                }
            }
            if (!item.preview) item.preview=await previewFor(key,inline,kind==="video").catch(()=>undefined);
            if (!item.preview) missing++;
        }
        nodes.push(item);
    }
    const links: TeamSnapshot["links"] = [];
    for (const line of project.connections) {
        const from = ids.get(line.fromNodeId);
        const to = ids.get(line.toNodeId);
        if (from !== undefined && to !== undefined) links.push([from, to]);
    }
    signal.throwIfAborted();
    return snapshotSchema.parse({ summary: { title: project.title, name, count: nodes.length, missing, prompts, personal }, nodes, links });
}
