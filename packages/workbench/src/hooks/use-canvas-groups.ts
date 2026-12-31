import { useMemo } from "react";
import { groupCanvasPages } from "@workbench/lib/canvas/canvas-pages";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";

export function useCanvasGroups() {
    const documents = useCanvasStore((state) => state.projects);
    return useMemo(() => groupCanvasPages(documents), [documents]);
}
