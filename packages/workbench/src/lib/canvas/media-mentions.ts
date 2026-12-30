import { nanoid } from "nanoid";
import type { CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType, type CanvasGenerationMode, type CanvasConnection } from "@infinite-canvas/shared/canvas/schema/canvas";
import { buildNodeMentionReferences, mediaExtension, mediaFileExtension } from "./canvas-resource-references";
import { canvasNeighbors } from "./graph-index";
import { readNodeResource } from "./node-registry";

const fileEnd = new RegExp(mediaFileExtension.source + "(?![\\w.-])", "gi");
const key = (value: string) => value.trim().normalize("NFC").toLowerCase();

// 文件名可以带空格。无扩展名的标题以标点或空格结束，也可以用引号包裹。
const mentions = /(?<![a-z0-9_%+.-])[@＠](?:"([^"\r\n]+)"|“([^”\r\n]+)”|「([^」\r\n]+)」|([^\s@＠，。！？；：、,;:!?【】「」“”"<>]+))/giu;

export function indexMedia(nodes: readonly ReadonlyCanvasNode[], targetId: string) {
    const titles = new Map<string, ReadonlyCanvasNode[]>();
    const stems = new Map<string, ReadonlyCanvasNode[]>();
    function add(index: typeof titles, name: string, node: ReadonlyCanvasNode) {
        if (!name) return;
        const entries = index.get(name);
        if (!entries) index.set(name, [node]);
        else if (!entries.some(item => item.id === node.id)) entries.push(node);
    }
    for (const node of nodes) {
        if (node.id === targetId || (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video)) continue;
        const name = key(node.title);
        add(titles, name, node);
        if (mediaExtension.test(name)) add(stems, name.replace(mediaExtension, ""), node);
        const aliases = node.metadata?.studioAliases;
        if (Array.isArray(aliases)) for (const alias of aliases) if (typeof alias === "string") add(stems, key(alias), node);
    }
    return (name: string) => titles.get(key(name)) ?? stems.get(key(name));
}

export function* mediaMentions(prompt: string, find: ReturnType<typeof indexMedia>) {
    for (const match of prompt.matchAll(mentions)) {
        const start = match.index;
        let end = start + match[0].length;
        let name = match[1] ?? match[2] ?? match[3] ?? match[4];
        if (match[4]) {
            if (name.startsWith("[node:")) continue;
            const bare = name.replace(/[.)）\]】》]+$/u, "");
            end -= name.length - bare.length;
            name = bare;
            // 剪贴板中的多行素材表通常在文件名后还有说明，只在完整文件名命中时扩展范围。
            if (!mediaExtension.test(name)) {
                const line = /^[^@＠\r\n，。！？；：、,;:!?]+/.exec(prompt.slice(start + 1))?.[0] ?? "";
                for (const part of line.matchAll(fileEnd)) {
                    const full = line.slice(0, part.index + part[0].length);
                    if (!find(full)) continue;
                    name = full;
                    end = start + 1 + full.length;
                    break;
                }
            }
        }
        if (name) yield { start, end, name, candidates: find(name) };
    }
}

export type ConnectedMediaMention = { start: number; end: number; label: string };

// 编辑器和生成请求共用同一套匹配规则。仅唯一命中且已连接的素材显示为引用。
export function connectedMediaMentions(prompt: string, nodes: readonly ReadonlyCanvasNode[], targetId: string, labels: ReadonlyMap<string, string>) {
    const matches: ConnectedMediaMention[] = [];
    if (!labels.size || !/[@＠]/.test(prompt)) return matches;
    for (const { start, end, candidates } of mediaMentions(prompt, indexMedia(nodes, targetId))) {
        if (candidates?.length !== 1) continue;
        const label = labels.get(candidates[0].id);
        if (label) matches.push({ start, end, label });
    }
    return matches;
}

// 只转换本次实际发送的素材。草稿始终保留原文件名，断开后可再次识别。
export function formatConnectedMediaMentions(prompt: string, nodes: readonly ReadonlyCanvasNode[], targetId: string, labels: ReadonlyMap<string, string>) {
    let result = "";
    let cursor = 0;
    for (const { start, end, label } of connectedMediaMentions(prompt, nodes, targetId, labels)) {
        result += prompt.slice(cursor, start) + label;
        cursor = end;
    }
    return result + prompt.slice(cursor);
}

export function resolveMediaMentions(ctx: CanvasNodeContext, mode: CanvasGenerationMode, prompt: string) {
    const nodes = ctx.getNodes();
    const connections = ctx.getConnections();
    const connected = new Set(buildNodeMentionReferences(ctx.node, nodes, connections, ctx.scope).map(ref => ref.nodeId));
    const downstream = new Set([ctx.node.id]);
    for (const id of downstream) {
        for (const node of canvasNeighbors({ nodes, connections }, id, "downstream", "connection")) downstream.add(node.id);
    }
    const issues = new Set<string>();
    const links: CanvasConnection[] = [];
    const matched = new Set<string>();
    for (const { name, candidates } of mediaMentions(prompt, indexMedia(nodes, ctx.node.id))) {
        if (!candidates || candidates.length > 1) {
            issues.add((candidates ? "重名" : "未找到") + " @" + name);
            continue;
        }
        const source = candidates[0];
        const resource = readNodeResource(source, "render", ctx.scope);
        if (!resource || (resource.kind !== "image" && resource.kind !== "video") || !(resource.storageKey || resource.url)) {
            issues.add("素材为空 @" + name);
            continue;
        }
        if (resource.kind === "video" && mode !== "video") {
            issues.add("当前节点不支持视频 @" + name);
            continue;
        }
        if (!connected.has(source.id)) {
            if (downstream.has(source.id)) {
                issues.add("会形成循环 @" + name);
                continue;
            }
            links.push({ id: nanoid(), fromNodeId: source.id, toNodeId: ctx.node.id });
            connected.add(source.id);
        }
        matched.add(source.id);
    }
    return { links, count: matched.size, issues: [...issues] };
}
