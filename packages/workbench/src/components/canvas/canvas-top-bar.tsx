import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import { UserStatusActions } from "@workbench/components/layout/user-status-actions";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";

export function CanvasTopBar({ canvasScope }: { canvasScope: ScopeBinding }) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const panel = { backgroundColor: theme.node.panel, color: theme.node.text };
    return <div className="pointer-events-none absolute inset-x-0 top-0 z-50 flex items-center justify-between gap-2 p-2 max-[1100px]:flex-wrap">
        <div className="pointer-events-auto flex h-12 min-w-0 max-w-full items-center rounded-xl px-2 max-[1100px]:shrink-0" style={panel}>
            <UserStatusActions variant="canvas" region="canvas-leading" canvasScope={canvasScope} />
        </div>
        <div className="pointer-events-auto ml-auto flex h-12 shrink-0 items-center rounded-xl pl-2 pr-1" style={panel}>
            <UserStatusActions variant="canvas" canvasScope={canvasScope} />
        </div>
    </div>;
}
