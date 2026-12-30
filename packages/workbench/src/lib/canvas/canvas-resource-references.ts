import { imageReferenceLabel } from "@workbench/lib/image-reference-prompt";

import { canvasGroupMembers, canvasNeighbors, canvasNodeIndex } from "@workbench/lib/canvas/graph-index";
import { readNodeResource } from "@workbench/lib/canvas/node-registry";
import { previewUrlFor } from "@workbench/services/image-storage";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { parseComposerTokens } from "@infinite-canvas/shared/canvas/config-references";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import type { CanvasSnapshot, ReadonlyCanvasNode, ReadonlyCanvasConnection } from "@infinite-canvas/plugin-sdk";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";

export type CanvasResourceKind = "image" | "video" | "audio" | "text";

export function getNodeMediaResource(node: ReadonlyCanvasNode, slotId: string | undefined, binding: ScopeBinding, mode: "render" | "execute") {
    if (binding.signal.aborted) {
        if (mode === "execute") binding.signal.throwIfAborted();
        return null;
    }
    const resource = readNodeResource(node, mode, binding, slotId);
    return resource && resource.kind !== "text" && (resource.storageKey || resource.url) ? { ...resource, kind: resource.kind } : null;
}

export type CanvasResourceReference = {
    id: string;
    nodeId: string;
    kind: CanvasResourceKind;
    label: string;
    title: string;
    previewUrl?: string;
    sourceUrl?: string;
    storageKey?: string;
    signal: AbortSignal;
    text?: string;
    active: boolean;
};

export function buildNodeMentionReferences(node: ReadonlyCanvasNode, nodes: readonly ReadonlyCanvasNode[], connections: readonly ReadonlyCanvasConnection[], binding?: ScopeBinding) {
    return labelResourceNodes(getMentionResourceNodes(node.id, nodes, connections, binding), true, binding);
}

export const mediaFileExtension = /\.(?:png|jpe?g|webp|gif|avif|bmp|heic|tiff?|mp4|mov|m4v|webm|mkv|avi|mpeg|mpg)/;
export const mediaExtension = new RegExp(mediaFileExtension.source + "$", "i");

// 编辑器和断线时使用同一规则，避免把“图片10”识别成“图片1”加上“0”。
export function referenceLabelPattern(labels: string[]) {
    const escaped = labels.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    // 文件名可能本身包含“图片1”。编辑和断线只处理文件名以外的编号。
    const quoted = /"[^"\r\n]+"|“[^”\r\n]+”|「[^」\r\n]+」/;
    const filename = /[^@＠\r\n，。！？；：、,;:!?]+?/.source + mediaFileExtension.source + /(?![\w.-])/.source;
    const title = /[^\s@＠，。！？；：、,;:!?]+/;
    return new RegExp(`[@＠](?:${quoted.source}|${filename}|${title.source})|(${escaped.join("|")})(?![0-9])`, "gi");
}

export function disconnectReferenceOps({ nodes, connections }: Pick<CanvasSnapshot, "nodes" | "connections">, connectionId: string, binding: ScopeBinding): CanvasDocumentOp[] {
    const edge = connections.find(item => item.id === connectionId);
    if (!edge) return [];
    const ops: CanvasDocumentOp[] = [{ type: "delete_connections", ids: [edge.id] }];
    const target = canvasNodeIndex(nodes).get(edge.toNodeId)?.node;
    const prompt = target?.metadata?.composerContent ?? target?.metadata?.prompt;
    if (!target || !prompt || !["image", "video", "audio", "text"].includes(target.type)) return ops;

    // 连线顺序决定引用编号。按节点身份一次性移除/重排标签，保留通过其他组仍可用的素材。
    const before = buildNodeMentionReferences(target, nodes, connections, binding);
    const remaining = connections.filter(item => item.id !== edge.id);
    const after = buildNodeMentionReferences(target, nodes, remaining, binding);
    const byId = new Map(after.map(ref => [ref.nodeId, ref.label]));
    const changes = new Map<string, string>();
    for (const ref of before) {
        // 先前被换成编号的文件引用，断线时仍可从原节点标题恢复。
        const file = (ref.kind === "image" || ref.kind === "video") && mediaExtension.test(ref.title);
        const mention = /[\s@＠，。！？；：、,;:!?【】「」“”]/.test(ref.title) ? `@"${ref.title}"` : `@${ref.title}`;
        const next = byId.get(ref.nodeId) ?? (file ? mention : "");
        if (ref.nodeId !== target.id && ref.label !== next) changes.set(ref.label, next);
    }
    const pattern = changes.size ? referenceLabelPattern([...changes.keys()]) : null;
    const content = parseComposerTokens(prompt).map(token => {
        if (token.type === "reference") {
            const removed = token.nodeId === edge.fromNodeId || before.some(ref => ref.nodeId === token.nodeId);
            return removed && !byId.has(token.nodeId) ? "" : token.value;
        }
        return pattern ? token.value.replace(pattern, (text, label) => changes.get(label) ?? text) : token.value;
    }).join("");
    // 只改编辑中的提示词，保留此前生成任务的原始记录。
    if (content !== prompt) ops.push({ type: "update_node", id: target.id, metadata: { composerContent: content } });
    return ops;
}

export function getMentionResourceNodes<T extends ReadonlyCanvasNode>(nodeId: string, nodes: readonly T[], connections: readonly ReadonlyCanvasConnection[], binding?: ScopeBinding) {
    const upstream = canvasNeighbors({ nodes, connections }, nodeId, "upstream", "connection") as T[];
    if (upstream.length) {
        const ownInputs: T[] = [];
        const seen = new Set<string>();
        const pushUnique = (candidate: T) => {
            if (seen.has(candidate.id)) return;
            seen.add(candidate.id);
            ownInputs.push(candidate);
        };
        for (const source of upstream) {
            if (source.type === CanvasNodeType.Group) {
                for (const member of canvasGroupMembers(nodes, source.id)) {
                    if (isResourceNode(member, "render", binding)) pushUnique(member);
                }
            } else if (isResourceNode(source, "render", binding)) {
                pushUnique(source);
            }
        }
        if (ownInputs.length) return ownInputs;
    }
    const node = canvasNodeIndex(nodes).get(nodeId)?.node as T | undefined;
    return node && isResourceNode(node, "render", binding) ? [node] : [];
}

export function getGenerationResourceNodes<T extends ReadonlyCanvasNode>(nodeId: string, nodes: readonly T[], connections: readonly ReadonlyCanvasConnection[], mode: "render" | "execute", binding?: ScopeBinding) {
    const upstream = canvasNeighbors({ nodes, connections }, nodeId, "upstream", "connection") as T[];
    return upstream.filter((node) => isCanvasReferenceNode(node, nodes, mode, binding));
}

function hasGroupResources(node: ReadonlyCanvasNode, nodes: readonly ReadonlyCanvasNode[], mode: "render" | "execute", binding?: ScopeBinding) {
    return node.type === CanvasNodeType.Group && canvasGroupMembers(nodes, node.id).some((member) => isResourceNode(member, mode, binding));
}

export function isCanvasReferenceNode(node: ReadonlyCanvasNode, nodes: readonly ReadonlyCanvasNode[], mode: "render" | "execute" = "render", binding?: ScopeBinding) {
    return isResourceNode(node, mode, binding) || hasGroupResources(node, nodes, mode, binding);
}

export function getGroupResourceNodes<T extends ReadonlyCanvasNode>(groupId: string, nodes: readonly T[], mode: "render" | "execute" = "render", binding?: ScopeBinding) {
    return canvasGroupMembers(nodes, groupId).filter((node) => isResourceNode(node, mode, binding));
}

function labelResourceNodes(nodes: readonly ReadonlyCanvasNode[], active: boolean, binding?: ScopeBinding) {
    const counts: Record<CanvasResourceKind, number> = { image: 0, video: 0, audio: 0, text: 0 };
    return nodes.flatMap((node): CanvasResourceReference[] => {
        const resource = readNodeResource(node, "render", binding);
        if (!resource) return [];
        const kind = resource.kind;
        const index = counts[kind]++;
        const label = labelForKind(kind, index);
        return [
            {
                id: node.id,
                nodeId: node.id,
                kind,
                label,
                title: node.title || label,
                previewUrl: kind === "image" ? previewUrlFor(resource.storageKey) : undefined,
                sourceUrl: resource.url,
                storageKey: resource.storageKey,
                signal: resource.signal,
                text: resource.text,
                active,
            },
        ];
    });
}

function labelForKind(kind: CanvasResourceKind, index: number) {
    if (kind === "image") return imageReferenceLabel(index);
    if (kind === "video") return "参考视频" + ` ${index + 1}`;
    if (kind === "audio") return "参考音频" + ` ${index + 1}`;
    return `文本${index + 1}`;
}

function isResourceNode(node: ReadonlyCanvasNode, mode: "render" | "execute" = "render", binding?: ScopeBinding) {
    return Boolean(readNodeResource(node, mode, binding));
}
