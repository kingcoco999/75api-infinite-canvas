import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";

export function selectedMedia(nodes: readonly ReadonlyCanvasNode[], ids: ReadonlySet<string>) {
    return nodes.filter(node => ids.has(node.id) && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video));
}

// 将纵向略有错位的节点视为同一行，保留从上到下、行内从左到右的阅读顺序。
function readingOrder(nodes: ReadonlyCanvasNode[]) {
    const sorted = [...nodes].sort((a, b) => a.position.y - b.position.y);
    const ordered: ReadonlyCanvasNode[] = [];
    for (let start = 0; start < sorted.length;) {
        const first = sorted[start];
        let end = start + 1;
        while (end < sorted.length && sorted[end].position.y - first.position.y < Math.min(first.height, sorted[end].height) / 2) end++;
        ordered.push(...sorted.slice(start, end).sort((a, b) => a.position.x - b.position.x));
        start = end;
    }
    return ordered;
}

export function arrangeMedia(nodes: readonly ReadonlyCanvasNode[], ids: ReadonlySet<string>, columns: number): CanvasDocumentOp[] {
    const media = readingOrder(selectedMedia(nodes, ids));
    if (media.length < 2) return [];
    const left = Math.min(...media.map(node => node.position.x));
    let x = left;
    let y = Math.min(...media.map(node => node.position.y));
    let rowHeight = 0;
    // 每行单独计算间距，其他行的宽图不会撑开这一行的窄图。
    const items = media.map((node, index) => {
        if (index > 0 && index % columns === 0) {
            x = left;
            y += rowHeight + 48;
            rowHeight = 0;
        }
        const item = { id: node.id, x, y };
        x += node.width + 50;
        rowHeight = Math.max(rowHeight, node.height);
        return item;
    });
    if (items.every((item, i) => item.x === media[i].position.x && item.y === media[i].position.y)) return [];
    const ops: CanvasDocumentOp[] = [{ type: "move_nodes", items }];
    // 同步外框，组内未选中的节点仍保留原位置和成员关系。
    const groups = new Set(media.map(node => node.metadata?.groupId));
    for (const groupId of groups) {
        if (!groupId) continue;
        const nodeIds = nodes.filter(node => node.metadata?.groupId === groupId).map(node => node.id);
        ops.push({ type: "set_group_members", groupId, nodeIds });
    }
    return ops;
}
