import { memo, useId, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Scissors } from "lucide-react";

import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import type { CanvasConnection, CanvasNodeData, Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { ConnectionHandle } from "@workbench/types/canvas";
import "./canvas-connections.css";

// The stroke cuts a narrow ribbon out of a feathered gradient. Motion follows
// the actual Bézier, including vertical connections and curves that double back.
const WireFlow = memo(function WireFlow({ path, edge, length, scale, lineWidth, left, top, width, height }: {
    path: string; edge: string; length: number; scale: number; lineWidth: number;
    left: number; top: number; width: number; height: number;
}) {
    const id = useId();
    // Keep the clock stable during pan, zoom and dragging. Stagger by connection,
    // so bringing another wire into view doesn't change the phase of its neighbours.
    const [clock] = useState(() => {
        const duration = 1.45 + 1.22 * Math.log1p(length * scale / 260);
        let hash = 0;
        for (const char of edge) hash = Math.imul(31, hash) + char.charCodeAt(0);
        const phase = Math.abs(Math.sin(hash * 1.618));
        return { dur: duration + "s", begin: "-" + (phase * duration) + "s" };
    });
    const span = Math.min(length * 0.48, 176 / scale);
    const pad = lineWidth + 5 / scale;
    if (!span) return null;
    return (
        <g aria-hidden="true" className="canvas-wire-flow" pointerEvents="none">
            <defs>
                <linearGradient id={id}>
                    <stop stopColor="currentColor" stopOpacity="0" />
                    <stop offset=".26" stopColor="currentColor" stopOpacity=".15" />
                    <stop offset=".57" stopColor="currentColor" stopOpacity=".7" />
                    <stop offset=".76" stopColor="currentColor" />
                    <stop offset=".86" className="wire-peak" />
                    <stop offset=".93" stopColor="currentColor" stopOpacity=".64" />
                    <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
                <mask id={id + "-track"} maskUnits="userSpaceOnUse" x={left - pad} y={top - pad} width={width + 2 * pad} height={height + 2 * pad}>
                    <g stroke="white" fill="none">
                        <path d={path} strokeWidth={lineWidth + 8 / scale} strokeOpacity=".05" />
                        <path d={path} strokeWidth={lineWidth + 3.5 / scale} strokeOpacity=".14" />
                        <path d={path} strokeWidth={lineWidth + .9 / scale} />
                    </g>
                </mask>
            </defs>
            <g mask={`url(#${id}-track)`}>
                <rect x={-.86 * span} y={-span / 2} width={span} height={span} fill={`url(#${id})`}>
                    <animateMotion path={path} rotate="auto" calcMode="spline" keyPoints="0;1" keyTimes="0;1"
                        keySplines=".32 .2 .66 .87" {...clock} repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.14;.8;1" {...clock} repeatCount="indefinite" />
                </rect>
            </g>
        </g>
    );
});

export function ConnectionPath({
    connection,
    from,
    to,
    active,
    flowing,
    scale,
    isInSelection,
    onCut,
    onSelect,
    onContextMenu,
}: {
    connection: CanvasConnection;
    from: CanvasNodeData;
    to: CanvasNodeData;
    active: boolean;
    flowing: boolean;
    scale: number;
    isInSelection?: (x: number, y: number) => boolean;
    onCut?: (id: string) => void;
    onSelect: () => void;
    onContextMenu?: (event: ReactMouseEvent<SVGPathElement>) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [cursor, setCursor] = useState<Position | null>(null);
    const cutting = onCut && cursor;
    const stroke = flowing || active ? theme.node.activeStroke : theme.node.muted;
    const showScissors = (event: ReactPointerEvent<SVGPathElement>) => {
        if (!onCut || event.pointerType === "touch" || event.buttons !== 0) return;
        if (isInSelection?.(event.clientX, event.clientY)) {
            setCursor(null);
            return;
        }
        setCursor({ x: event.clientX, y: event.clientY });
    };
    const startX = from.position.x + from.width;
    const startY = from.position.y + from.height / 2;
    const endX = to.position.x;
    const endY = to.position.y + to.height / 2;
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(dx * 0.5, 50);
    const lineWidth = Math.max(1.55 / scale, 2);
    const pathD = `M ${startX} ${startY} C ${startX + curvature} ${startY}, ${endX - curvature} ${endY}, ${endX} ${endY}`;

    return (
        <g className={flowing ? "canvas-wire-selected" : undefined}
            style={flowing ? { "--wire-ink": stroke } as CSSProperties : undefined}>
            <path
                data-connection-id={connection.id}
                d={pathD}
                stroke="transparent"
                strokeWidth={16 / scale}
                fill="none"
                style={{ cursor: cutting ? "none" : isInSelection ? "inherit" : "pointer", pointerEvents: "stroke" }}
                onPointerEnter={showScissors}
                onPointerMove={showScissors}
                onPointerLeave={() => setCursor(null)}
                onPointerCancel={() => setCursor(null)}
                onPointerDown={(event) => {
                    if (event.button !== 0 || event.pointerType === "touch") setCursor(null);
                }}
                onClick={(event) => {
                    event.stopPropagation();
                    if (isInSelection?.(event.clientX, event.clientY)) return;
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
                className="canvas-wire-line"
                d={pathD}
                stroke={stroke}
                strokeWidth={flowing ? lineWidth : active ? 3 : 2}
                strokeOpacity={active ? 1 : 0.82}
                fill="none"
                style={{ filter: active && !flowing ? `drop-shadow(0 0 8px color-mix(in srgb, ${stroke} 40%, transparent))` : undefined, pointerEvents: "none" }}
            />
            {flowing && <WireFlow path={pathD} edge={connection.id} scale={scale} lineWidth={lineWidth}
                length={Math.hypot(dx, endY - startY)} left={Math.min(startX, endX - curvature)} top={Math.min(startY, endY)}
                width={Math.max(startX + curvature, endX) - Math.min(startX, endX - curvature)} height={Math.abs(endY - startY)} />}
            {/* 剪刀是鼠标光标，保持屏幕尺寸，命中和点击仍只由当前路径接收。 */}
            {cutting && createPortal(
                <Scissors aria-hidden="true" className="pointer-events-none fixed z-[1100] size-5 -translate-x-1/2 -translate-y-1/2"
                    strokeWidth={2.25} style={{ left: cutting.x, top: cutting.y, color: theme.node.activeStroke,
                        filter: `drop-shadow(0 0 1px ${theme.node.panel}) drop-shadow(0 0 2px ${theme.node.panel})` }} />,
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
