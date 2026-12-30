import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { detachGeneration } from "@infinite-canvas/shared/canvas/ops/detach-generation";

export function cloneNodeForCopy(node: ReadonlyCanvasNode): CanvasNodeData {
    return detachGeneration(node as CanvasNodeData);
}
