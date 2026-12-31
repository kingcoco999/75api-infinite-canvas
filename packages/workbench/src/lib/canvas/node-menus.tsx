import { Copy, Group, Trash2, Ungroup, ListVideo, Download, Expand } from "lucide-react";
import type { PluginMenuItem } from "@infinite-canvas/plugin-sdk";
import { canvasApply, canvasDeleteNodes, canvasGroupNodes, canvasUngroupNodes, menus, nodeDuplicate } from "@infinite-canvas/plugin-sdk/builtin";
import { hostActions } from "./host-actions";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { ArrangeMediaMenu } from "@workbench/components/canvas/arrange-media-menu";
import { toast } from "sonner";
import { downloadNumbered } from "./studio-batch";
import { studioEnabled, useStudio } from "./studio";
import { canEnlargeVideoFrames, enlargeVideoFrames, selectedMedia } from "./arrange-media";
import { disconnectReferenceOps } from "./canvas-resource-references";
import type { CanvasSession } from "./canvas-session";

export function registerCanvasNodeMenus(session: CanvasSession) {
    return builtinPlugin.extensions.contribute(menus, {
        id: "builtin:canvas-node-actions",
        value: {
            id: "builtin:canvas-node-actions",
            locations: ["canvas.nodeContext", "canvas.connectionContext", "canvas.selectionToolbar"],
            transform: ({ ctx, canvas, target, items }) => {
                if (session.signal.aborted || canvas.projectId !== session.projectId) return items;
                const options = { scope: canvas.scope };
                if (target.location === "canvas.connectionContext") return [...items, {
                    id: "builtin:delete", type: "action", icon: <Trash2 />, title: "删除", danger: true,
                    run: () => ctx.commands.execute(canvasApply, { ops: disconnectReferenceOps(canvas.getSnapshot(), target.connectionId, canvas.scope) }, options),
                }];
                if (target.location !== "canvas.nodeContext" && target.location !== "canvas.selectionToolbar") return items;
                const nodeIds = target.location === "canvas.selectionToolbar" ? [...target.nodeIds] : [target.nodeId];
                const actions: PluginMenuItem[] = [];
                for (const [command, title, tooltip, Icon] of [[canvasGroupNodes, "打组", "用组节点包住选中节点", Group], [canvasUngroupNodes, "解散组", "取消节点分组", Ungroup]] as const) {
                    // 组节点已有独立的解散工具，组内成员也需要一个解散入口。
                    if (target.location === "canvas.nodeContext" && !canvas.getNodes().find(node => node.id === target.nodeId)?.metadata?.groupId) continue;
                    if (!ctx.commands.canExecute(command, { nodeIds }, options)) continue;
                    actions.push({
                        id: command === canvasGroupNodes ? "builtin:group" : "builtin:ungroup",
                        type: "action", icon: <Icon className="size-4" />, title, tooltip,
                        run: () => ctx.commands.execute(command, { nodeIds }, options),
                    });
                }
                if (target.location === "canvas.nodeContext") return [...actions, ...items, {
                    id: "builtin:duplicate", type: "action", icon: <Copy />, title: "复制", tooltip: "复制节点",
                    disabled: !ctx.commands.canExecute(nodeDuplicate, { nodeId: target.nodeId }, options),
                    run: () => ctx.commands.execute(nodeDuplicate, { nodeId: target.nodeId }, options),
                }];
                const selected = new Set(nodeIds);
                const media = selectedMedia(canvas.getNodes(), selected);
                if (media.length >= 2) {
                    actions.push({ id: "builtin:arrange-media", type: "content", title: "规整排列", Content: ArrangeMediaMenu });
                }
                if (media.some(n => n.type === "video") && canEnlargeVideoFrames(canvas.getSnapshot(), selected)) {
                    actions.push({
                        id: "builtin:enlarge-videos", type: "action", icon: <Expand />, title: "放大视频框",
                        tooltip: "按参考图宽度等比放大并排好选中的视频，不改变输出分辨率",
                        run: async () => {
                            const snapshot = canvas.getSnapshot();
                            if (snapshot.selection.nodeIds.length !== selected.size || snapshot.selection.nodeIds.some(id => !selected.has(id))) return;
                            const ops = enlargeVideoFrames(snapshot, selected);
                            if (ops.length) await canvas.transact(ops);
                            else toast.info("视频框已达到参考宽度。");
                        },
                    });
                }
                if (studioEnabled && media.length) {
                    actions.push({ id:"builtin:studio-batch", type:"action", title:"批量生成", icon:<ListVideo />, tooltip:"预估费用并生成视频",
                        run:() => { useStudio.getState().show("batch",nodeIds); } });
                    actions.push({ id:"builtin:studio-save", type:"action", title:media.every(node => node.type === "video") ? "下载视频" : "编号下载", icon:<Download />, tooltip:"按画布顺序编号，可在下载前修改视频文件名",
                        run:async() => {
                            const project=useStudio.getState().project;
                            if(!project||project.session!==session)return;
                            try {
                                const message = await downloadNumbered(project, nodeIds);
                                if (message) toast.success(message);
                            }
                            catch(error){toast.error(error instanceof Error?error.message:"无法导出，请确认素材可用。");}
                        } });
                }
                return [...actions, ...items, { id: "builtin:selection:separator", type: "separator" }, {
                    id: "builtin:duplicate", type: "action", icon: <Copy />, title: "复制",
                    tooltip: `复制选中的 ${nodeIds.length} 个节点`,
                    run: () => hostActions.canvasDuplicateNodes({ nodeIds }, session.signal),
                }, {
                    id: "builtin:delete", type: "action", icon: <Trash2 />, danger: true,
                    title: `删除 (${nodeIds.length})`, tooltip: `删除选中的 ${nodeIds.length} 个节点`,
                    disabled: !ctx.commands.canExecute(canvasDeleteNodes, { nodeIds }, options),
                    run: () => ctx.commands.execute(canvasDeleteNodes, { nodeIds }, options),
                }];
            },
        },
    });
}
