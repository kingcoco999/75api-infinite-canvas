import { useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Scissors } from "lucide-react";

import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData, Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { ConnectionHandle } from "@workbench/types/canvas";

export function ConnectionPath({
    connection,
    from,
    to,
    active,
    scale,
    onCut,
    onSelect,
    onContextMenu,
}: {
    connection: CanvasConnection;
    from: CanvasNodeData;
    to: CanvasNodeData;
    active: boolean;
    scale: number;
    onCut?: (id: string) => void;
    onSelect: () => void;
    onContextMenu?: (event: ReactMouseEvent<SVGPathElement>) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [cursor, setCursor] = useState<Position | null>(null);
    const cutting = onCut && cursor;
    const stroke = cutting ? "var(--destructive)" : active ? theme.node.activeStroke : theme.node.muted;
    const showScissors = (event: ReactPointerEvent<SVGPathElement>) => {
        if (!onCut || event.pointerType === "touch" || event.buttons !== 0) return;
        setCursor({ x: event.clientX, y: event.clientY });
    };
    const startX = from.position.x + from.width;
    const startY = from.position.y + from.height / 2;
    const endX = to.position.x;
    const endY = to.position.y + to.height / 2;
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(dx * 0.5, 50);
    const pathD = `M ${startX} ${startY} C ${startX + curvature} ${startY}, ${endX - curvature} ${endY}, ${endX} ${endY}`;

    return (
        <g>
            <path
                data-connection-id={connection.id}
                d={pathD}
                stroke="transparent"
                strokeWidth={16 / scale}
                fill="none"
                style={{ cursor: cutting ? "none" : "pointer", pointerEvents: "stroke" }}
                onPointerEnter={showScissors}
                onPointerMove={showScissors}
                onPointerLeave={() => setCursor(null)}
                onPointerCancel={() => setCursor(null)}
                onPointerDown={(event) => {
                    if (event.button !== 0 || event.pointerType === "touch") setCursor(null);
                }}
                onClick={(event) => {
                    event.stopPropagation();
                    if (cutting && event.button === 0) {
                        setCursor(null);
                        onCut(connection.id);
                    } else onSelect();
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setCursor(null);
                    onContextMenu?.(event);
                }}
            />
            <path
                d={pathD}
                stroke={stroke}
                strokeWidth={cutting ? 3 / scale : active ? 3 : 2}
                strokeOpacity={cutting || active ? 1 : 0.82}
                fill="none"
                style={{ filter: cutting || active ? `drop-shadow(0 0 8px color-mix(in srgb, ${stroke} 40%, transparent))` : undefined, pointerEvents: "none" }}
            />
            {/* 剪刀是鼠标光标，保持屏幕尺寸，命中和点击仍只由当前路径接收。 */}
            {cutting && createPortal(
                <span aria-hidden="true" className="pointer-events-none fixed z-[1100] grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border shadow-md"
                    style={{ left: cutting.x, top: cutting.y, color: stroke, borderColor: stroke, background: theme.toolbar.panel }}>
                    <Scissors className="size-4" />
                </span>,
                document.body,
            )}
        </g>
    );
}

export function ActiveConnectionPath({ node, handle, mouseWorld, target }: { node?: CanvasNodeData; handle: ConnectionHandle; mouseWorld: Position; target?: CanvasNodeData }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (!node) return null;

    const startX = handle.handleType === "source" ? node.position.x + node.width : mouseWorld.x;
    const startY = handle.handleType === "source" ? node.position.y + node.height / 2 : mouseWorld.y;
    const endX = handle.handleType === "source" ? mouseWorld.x : node.position.x;
    const endY = handle.handleType === "source" ? mouseWorld.y : node.position.y + node.height / 2;
    const snappedStartX = handle.handleType === "target" && target ? target.position.x + target.width : startX;
    const snappedStartY = handle.handleType === "target" && target ? target.position.y + target.height / 2 : startY;
    const snappedEndX = handle.handleType === "source" && target ? target.position.x : endX;
    const snappedEndY = handle.handleType === "source" && target ? target.position.y + target.height / 2 : endY;
    const distance = Math.abs(snappedEndX - snappedStartX);
    const pathD = `M ${snappedStartX} ${snappedStartY} C ${snappedStartX + distance * 0.5} ${snappedStartY}, ${snappedEndX - distance * 0.5} ${snappedEndY}, ${snappedEndX} ${snappedEndY}`;

    return <path d={pathD} stroke={theme.node.activeStroke} strokeWidth="2" fill="none" strokeDasharray="5,5" />;
}
