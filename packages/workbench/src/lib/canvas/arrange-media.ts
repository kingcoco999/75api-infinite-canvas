import type { CanvasSnapshot, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { referenceWidth, videoGrid } from "./canvas-node-size";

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

function videoReferences(snapshot: CanvasSnapshot, ids: ReadonlySet<string>) {
    const { nodes, connections } = snapshot;
    const videos = nodes.filter(n => ids.has(n.id) && n.type === CanvasNodeType.Video);
    const moving = new Set(videos.map(n => n.id));
    const linked = new Set(connections.filter(c => moving.has(c.toNodeId)).map(c => c.fromNodeId));
    const images = nodes.filter(n => n.type === CanvasNodeType.Image && linked.has(n.id));
    const unit = referenceWidth(images);
    return { videos, images, moving, unit };
}

export function canEnlargeVideoFrames(snapshot: CanvasSnapshot, ids: ReadonlySet<string>) {
    const { videos, unit } = videoReferences(snapshot, ids);
    return videos.some(video => video.width < unit);
}

export function enlargeVideoFrames(snapshot: CanvasSnapshot, ids: ReadonlySet<string>): CanvasDocumentOp[] {
    const { nodes } = snapshot;
    const { videos: selection, images, moving, unit } = videoReferences(snapshot, ids);
    if (selection.every(video => video.width >= unit)) return [];
    const videos = readingOrder(selection);
    const frames = videos.map(n => {
        const width = Math.max(unit, n.width);
        return { width, height: width * n.height / n.width };
    });
    const imageHeight = images.length ? Math.max(...images.map(n => n.position.y + n.height)) - Math.min(...images.map(n => n.position.y)) : 0;
    const grid = videoGrid(frames, unit, imageHeight);
    const top = Math.min(...videos.map(n => n.position.y));
    const initialLeft = Math.min(...videos.map(n => n.position.x));
    let left = initialLeft;
    for (const image of images) {
        const right = image.position.x + image.width;
        if (right <= initialLeft) left = Math.max(left, right + unit);
    }
    // Leave unselected nodes in place, even when a wider row needs more room.
    const width = Math.max(...grid.boxes.map(b => b.x + b.width));
    const obstacles = nodes.filter(n => !moving.has(n.id) && n.type !== CanvasNodeType.Group &&
        n.position.y < top + grid.height && n.position.y + n.height > top).sort((a, b) => a.position.x - b.position.x);
    for (const node of obstacles) {
        if (node.position.x >= left + width) break;
        if (node.position.x + node.width > left) left = node.position.x + node.width + unit * .25;
    }
    const ops: CanvasDocumentOp[] = videos.map((node, i) => {
        const box = grid.boxes[i];
        return { type: "update_node", id: node.id, metadata: { studioScene: true },
            patch: { width: box.width, height: box.height, position: { x: left + box.x, y: top + box.y } } };
    });
    for (const groupId of new Set(videos.map(n => n.metadata?.groupId))) {
        if (groupId) ops.push({ type: "set_group_members", groupId, nodeIds: nodes.filter(n => n.metadata?.groupId === groupId).map(n => n.id) });
    }
    return ops;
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
