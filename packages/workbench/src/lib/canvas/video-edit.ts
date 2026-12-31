import { nanoid } from "nanoid";
import { z } from "zod";
import { parseComposerTokens } from "@infinite-canvas/shared/canvas/config-references";
import { CanvasNodeType, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { readMediaBlob, uploadMediaFile } from "@workbench/services/file-storage";
import { inferVideoRatio } from "@workbench/lib/media-size";
import { createCanvasNode, imageMetadata, videoMetadata } from "./canvas-node-factory";
import { prepareImage } from "./canvas-session-media";
import { readNodeResource } from "./node-registry";
import { registerCanvasNodeAsset } from "./register-canvas-asset";
import { nodePrompt, type StudioProject } from "./studio";
import { boundaryFrames, renderCut, type Cut } from "./video-edit-media";

export type VideoTool = "retake" | "edit" | "merge";
export type VideoTarget = { node: CanvasNodeData; mode: VideoTool };
export type ReferenceMode = "video" | "frames" | "first" | "images" | "text";
type Request = {
    mode: Exclude<VideoTool, "merge">; input: ReferenceMode; prompt: string; model: string;
    quality: string; seconds: string; images: CanvasNodeData[]; cut: Cut; source: Blob;
};

const unit = z.number().min(0).max(1);
const recipe = z.object({
    original: z.string(), key: z.string(),
    start: z.number().finite().nonnegative(), end: z.number().finite().positive(),
    area: z.object({ x: unit, y: unit, width: unit, height: unit }).optional(),
});

export function loadVideo(node: CanvasNodeData, signal: AbortSignal) {
    const ref = readNodeResource(node, "export");
    if (ref?.kind !== "video" || !(ref.storageKey || ref.url)) throw Error("节点没有可用视频。");
    return readMediaBlob(ref.storageKey, ref.url, { signal });
}

async function sourceKey(node: CanvasNodeData, original: Blob) {
    if (node.metadata?.storageKey) return node.metadata.storageKey;
    // Remote URLs can expire or return different files. Do not persist signed links in the take.
    const digest = await crypto.subtle.digest("SHA-256", await original.arrayBuffer());
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function editContext(project: StudioProject, target: VideoTarget, signal: AbortSignal) {
    const { nodes, connections } = project.session.getSnapshot();
    const active = current(project, target.node);
    const parsed = recipe.safeParse(active.metadata?.videoRetake);
    if (target.mode === "merge" && !parsed.success) throw Error("无法读取重拍记录，请在原片中导入替换片段。");
    const stored = target.mode === "merge" ? parsed.data : undefined;
    const source = nodes.find(n => n.id === (stored?.original ?? active.id));
    if (!source || source.type !== "video" || source.metadata?.status === "loading") {
        throw Error("原视频节点已删除或替换。重拍片段仍可单独使用。");
    }
    const original = await loadVideo(source, signal);
    if (stored && stored.key !== await sourceKey(source, original)) throw Error("原片已更换，无法按旧选区合成。");
    const take = stored ? await loadVideo(active, signal) : undefined;
    const images = connections.filter(c => c.toNodeId === source.id).flatMap(c => {
        const node = nodes.find(n => n.id === c.fromNodeId);
        return node?.type === "image" && readNodeResource(node, "render")?.kind === "image" ? [node] : [];
    });
    const prompt = parseComposerTokens(nodePrompt(source)).map(t => t.type === "text" ? t.value :
        nodes.find(n => n.id === t.nodeId)?.title ?? "").join("");
    return { source, stored, images, prompt, original, take };
}

function current(project: StudioProject, source: CanvasNodeData) {
    const node = project.session.getSnapshot().nodes.find(n => n.id === source.id);
    if (!node || node.type !== source.type || node.metadata?.status === "loading" ||
        node.metadata?.storageKey !== source.metadata?.storageKey || node.metadata?.content !== source.metadata?.content) {
        throw Error("素材已变化，请重新打开视频编辑。");
    }
    return node;
}

// Keep the take and any new reference nodes together, clear of existing work.
function place(project: StudioProject, anchor: CanvasNodeData, output: CanvasNodeData, refs: CanvasNodeData[]) {
    const gap = 80;
    const height = Math.max(anchor.height, refs.reduce((sum, n) => sum + n.height + gap, -gap));
    const width = anchor.width + (refs.length ? gap + Math.max(...refs.map(n => n.width)) : 0);
    let x = anchor.position.x + anchor.width + gap;
    const y = anchor.position.y + (anchor.height - height) / 2;
    const obstacles = project.session.getSnapshot().nodes
        .filter(n => n.type !== "group" && n.position.y < y + height + gap && n.position.y + n.height + gap > y)
        .sort((a, b) => a.position.x - b.position.x);
    for (const n of obstacles) {
        if (n.position.x >= x + width + gap) break;
        x = Math.max(x, n.position.x + n.width + gap);
    }
    let top = y;
    for (const n of refs) { n.position = { x, y: top }; top += n.height + gap; }
    output.position = { x: x + width - anchor.width, y: anchor.position.y };
    output.width = anchor.width;
    output.height = anchor.height;
}

export async function saveCut(project: StudioProject, source: CanvasNodeData, blob: Blob, title: string, signal: AbortSignal) {
    const file = await uploadMediaFile(blob, "media", signal);
    signal.throwIfAborted();
    if (!file.width || !file.height) throw Error("无法读取合成视频，请检查本机编码支持。");
    const anchor = current(project, source);
    const output = createCanvasNode(CanvasNodeType.Video, anchor.position, videoMetadata(file));
    output.title = title;
    place(project, anchor, output, []);
    await project.commit([{ type: "add_node", node: output }], [output.id]);
    void registerCanvasNodeAsset(output, "视频编辑");
    if (!project.session.signal.aborted) project.focus(output.id);
}

export async function prepareTake(project: StudioProject, original: CanvasNodeData, request: Request,
    signal: AbortSignal, progress: (v: number) => void) {
    const { source, input, cut, images, mode } = request;
    const refs: CanvasNodeData[] = [];
    if (input === "video") {
        // Only send the selected visuals. Original sound stays on this device.
        const clip = await renderCut(source, cut, undefined, false, signal, progress);
        const media = await uploadMediaFile(clip, "media", signal);
        if (!media.width || !media.height) throw Error("截取的片段不可用，请重新选择时间。");
        const ref = createCanvasNode(CanvasNodeType.Video, original.position, videoMetadata(media));
        ref.title = "原片选段 · " + cut.start + "–" + cut.end + " 秒";
        refs.push(ref);
    } else if (input === "first" || input === "frames") {
        const frames = await boundaryFrames(source, cut, input === "frames", signal);
        for (const frame of frames) {
            const ref = createCanvasNode(CanvasNodeType.Image, original.position, imageMetadata(await prepareImage(frame, signal)));
            ref.title = refs.length ? "重拍尾帧" : "重拍首帧";
            refs.push(ref);
        }
    }
    const key = await sourceKey(original, source);
    signal.throwIfAborted();
    const anchor = current(project, original);
    for (const ref of refs) {
        const scale = refs.length === 2 ? .5 : .72;
        ref.width = Math.round(anchor.width * scale);
        ref.height = Math.round(anchor.height * scale);
    }
    const width = anchor.metadata?.naturalWidth || anchor.width, height = anchor.metadata?.naturalHeight || anchor.height;
    const instructions = mode === "edit" ? "编辑输入视频，保留未指定修改的场景、人物和运镜。" :
        input === "video" ? "重拍输入片段，保持与原片前后动作、构图和光线连贯。" :
        input === "frames" ? "以第 1 张图为首帧、第 2 张图为尾帧，动作自然衔接。" :
        input === "first" ? "从输入图片的画面开始，保持人物和场景一致。" : "";
    const pct = (v: number) => Math.round(v * 100) + "%";
    const a = cut.area;
    const location = a ? "区域以画面左上角为原点，横向 " + pct(a.x) + " 到 " + pct(a.x + a.width)
        + "，纵向 " + pct(a.y) + " 到 " + pct(a.y + a.height) + "。仅修改该处，保持原构图和边缘连续。" : "";
    const prompt = [instructions, location, request.prompt.trim()].filter(Boolean).join("\n");
    const output = createCanvasNode(CanvasNodeType.Video, anchor.position, {
        model: request.model, seconds: request.seconds, vquality: request.quality,
        size: inferVideoRatio(Math.round(width) + "x" + Math.round(height)),
        videoMode: input === "video" || input === "images" ? "reference" : "frames",
        generateAudio: "false", prompt, composerContent: prompt, studioScene: true,
        videoRetake: { original: original.id, key, ...cut },
    });
    output.title = (mode === "edit" ? "编辑" : "重拍") + " · " + cut.start + "–" + cut.end + " 秒";
    place(project, anchor, output, refs);
    const ops: CanvasDocumentOp[] = [...refs, output].map(node => ({ type: "add_node", node }));
    for (const ref of [...refs, ...images.map(n => current(project, n))]) {
        ops.push({ type: "connect_nodes", connection: { id: nanoid(), fromNodeId: ref.id, toNodeId: output.id } });
    }
    await project.commit(ops, [output.id]);
    return { output, prompt };
}
