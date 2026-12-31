import { useEffect, useState, useSyncExternalStore } from "react";
import { motion } from "motion/react";
import { ArrowUp, AtSign, LoaderCircle, Maximize2, Square } from "lucide-react";
import { MOTION_POPOVER_SPRING } from "@workbench/components/ui/react-bits";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { CanvasDialog } from "./canvas-dialog";

import { ModelPicker } from "@workbench/components/model-picker";
import { defaultConfig, modelVideoSeconds, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@workbench/stores/use-config-store";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { computeMediaSize, inferMediaScale } from "@workbench/lib/media-size";
import { getNodeDefinition } from "@workbench/lib/canvas/node-registry";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasPromptLibrary } from "./canvas-prompt-library";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasPromptChipInput } from "./canvas-prompt-chip-input";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import { type CanvasGenerationMode, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasNodeContext, CanvasPluginHost, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { canvasApply, nodeGenerate, nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { hostActions } from "@workbench/lib/canvas/host-actions";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { workspaceBinding } from "@workbench/lib/plugins/registry";
import { getCommandErrorMessage } from "@workbench/lib/error-debug";
import { buildNodeMentionReferences, disconnectReferenceOps } from "@workbench/lib/canvas/canvas-resource-references";
import { connectedMediaMentions, resolveMediaMentions } from "@workbench/lib/canvas/media-mentions";
import { applyNodeConfigPatch } from "@workbench/lib/canvas/canvas-node-factory";
import { isStandaloneImportedImage, resolveNodeImageScale } from "@workbench/lib/canvas/canvas-generation-helpers";
import { isNodeGenerationStopped } from "@workbench/lib/canvas/confirm-node-stop";
import { costText, estimate, studioEnabled, useStudio } from "@workbench/lib/canvas/studio";
import { CanvasNodeReferenceBar } from "./canvas-node-reference-bar";

export type CanvasNodeGenerationMode = CanvasGenerationMode;

type CanvasNodePromptPanelProps = {
    ctx: CanvasNodeContext;
    session: CanvasPluginHost["canvas"];
    mode: CanvasNodeGenerationMode;
    onImageSettingsOpenChange?: (open: boolean) => void;
};

export function CanvasNodePromptPanel({ ctx, session, mode, onImageSettingsOpenChange }: CanvasNodePromptPanelProps) {
    const { node, isGenerating: isRunning } = ctx;
    // 仅改变连线时节点本身可能没有变化，打开的面板仍需立即刷新参考栏。
    const connections = useSyncExternalStore(ctx.subscribe, ctx.getConnections, ctx.getConnections);
    const nodes = ctx.getNodes();
    const connectedNodes = ctx.getUpstream();
    const mentionReferences = buildNodeMentionReferences(node, nodes, connections, ctx.scope);
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const fixedRatio = mode === "image" ? getNodeDefinition(node.type)?.useBuiltinPanel?.imageAspectRatio : undefined;
    const nodeConfig = buildNodeConfig(globalConfig, node, mode);
    const studioProfile = useStudio(s => s.profile);
    // 固定宽高比的节点只保留分辨率选择，尺寸统一按该比例换算，一次生成一张。
    const fixedScale = inferMediaScale(nodeConfig.size, nodeConfig.imageScale);
    const resolvedFixedScale = fixedScale === "auto" ? "2k" : fixedScale;
    const config = fixedRatio ? { ...nodeConfig, size: computeMediaSize(resolvedFixedScale, fixedRatio), imageScale: resolvedFixedScale, count: "1" } : nodeConfig;
    const quote = studioEnabled && studioProfile && (mode === "video" || mode === "image")
        ? estimate(config, studioProfile, mode) : undefined;
    const price = quote?.eligible && !quote.disabled && (mode === "video" || quote.amount != null)
        ? quote.amount == null ? "¥—" : costText(quote.amount) : undefined;
    const priceHint = quote?.disabled ? "模型已停用" : !price ? undefined : quote?.amount == null
        ? "当前模型和画质暂无参考价" : "参考价 " + price + "，以实际结算为准";
    const hasTextContent = mode === "text" && Boolean(node.metadata?.content);
    const hasUpstreamReferences = mentionReferences.some((reference) => reference.nodeId !== node.id);
    const hasImageContent = mode === "image" && !hasUpstreamReferences && (isStandaloneImportedImage(node) || node.metadata?.imageEditMode === "source" && Boolean(node.metadata?.references?.length));
    const canUseReferences = mentionReferences.some((reference) => reference.nodeId !== node.id && (mode === "audio" ? reference.kind === "text" : mode !== "text" || reference.kind === "text" || reference.kind === "image"));
    const [prompt, setPrompt] = useState(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
    const fileMentions = connectedMediaMentions(prompt, nodes, node.id, new Map(mentionReferences
        .filter(ref => ref.active && ref.nodeId !== node.id && (ref.kind === "image" && mode !== "audio" || ref.kind === "video" && mode === "video"))
        .map(ref => [ref.nodeId, ref.label])));
    const [expanded, setExpanded] = useState(false);
    const [linking, setLinking] = useState(false);
    const [mentionRevision, setMentionRevision] = useState(0);
    const report = (error: unknown) => { if (!ctx.scope.signal.aborted) void toast.error(getCommandErrorMessage(error), workbenchMessageOptions.error); };
    const onConfigChange = (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        const current = ctx.getNode(nodeId);
        if (!current) return;
        const next = applyNodeConfigPatch(structuredClone(current) as CanvasNodeData, patch);
        const size = next.width !== current.width || next.height !== current.height ? { width: next.width, height: next.height, position: next.position } : undefined;
        void ctx.commands.execute(canvasApply, { ops: [{ type: "update_node", id: nodeId, metadata: patch, patch: size }] }, { scope: ctx.scope }).catch(report);
    };
    const onStartReferenceSelection = (nodeId: string) => { void hostActions.nodeSelectReferences({ nodeId }, ctx.scope.signal).catch(report); };
    const onDisconnectReference = (fromNodeId: string, toNodeId: string) => {
        const current = ctx.getConnections();
        const edge = current.find(item => item.fromNodeId === fromNodeId && item.toNodeId === toNodeId);
        if (!edge) return;
        const ops = disconnectReferenceOps({ nodes: ctx.getNodes(), connections: current }, edge.id, ctx.scope);
        void ctx.commands.execute(canvasApply, { ops }, { scope: ctx.scope }).catch(report);
    };

    // 同步撤销/重做恢复的提示词，生成过程中仍保留正在编辑的草稿。
    useEffect(() => {
        if (!isRunning) setPrompt(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id, node.metadata?.composerContent]);

    const updatePrompt = (value: string) => {
        setPrompt(value);
        onConfigChange(node.id, { composerContent: value });
    };

    const linkMentions = async () => {
        if (linking || isRunning) return;
        setLinking(true);
        try {
            const { links, count, issues } = resolveMediaMentions(ctx, mode, prompt);
            if (links.length) {
                const ops = links.map(connection => ({ type: "connect_nodes" as const, connection }));
                await ctx.commands.execute(canvasApply, { ops }, { scope: ctx.scope });
            }
            if (ctx.scope.signal.aborted) return;
            // 已有连线时重新粘贴的内容仍是纯文本，点击识别也要刷新两个编辑器。
            if (count) setMentionRevision(revision => revision + 1);
            const summary = `已引用 ${count} 个素材，新增 ${links.length} 条连线`;
            if (issues.length) {
                const details = issues.slice(0, 3).join("、") + (issues.length > 3 ? `等 ${issues.length} 项` : "");
                toast.warning(`${summary}。${details}，已保留原文。`, workbenchMessageOptions.warning);
            } else if (count) toast.success(summary, workbenchMessageOptions.success);
            else toast.info("没有新的 @素材。请在提示词中写入 @文件名，例如 @人物.png", workbenchMessageOptions.info);
        } catch (error) {
            report(error);
        } finally {
            setLinking(false);
        }
    };

    const mentionButton = mode !== "audio" && (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className="ml-auto size-10 shrink-0 rounded-full"
                    style={{ color: theme.node.text }} disabled={isRunning || linking}
                    aria-label="识别 @素材并连线" onClick={() => void linkMentions()}>
                    {linking ? <LoaderCircle className="size-4 animate-spin" /> : <AtSign className="size-4" />}
                </Button>
            </TooltipTrigger>
            <TooltipContent>识别提示词中的 @文件名，自动连线并引用{mode === "video" ? "图片或视频" : "图片"}</TooltipContent>
        </Tooltip>
    );

    const canSubmit = !linking && !isRunning && (Boolean(prompt.trim()) || canUseReferences);
    const submit = () => {
        if (!canSubmit) return;
        const text = prompt;
        // 生成绑定画布会话。面板收起只取消选中，不能中断已经提交并计费的请求。
        const scope = Object.freeze({ ...workspaceBinding, kind: "project" as const, projectId: session.projectId, signal: session.signal });
        void executeCommand(nodeGenerate, { nodeId: node.id, mode, prompt: text }, { scope }).catch((error) => {
            if (!session.signal.aborted && !isNodeGenerationStopped(error)) {
                void toast.error(getCommandErrorMessage(error), workbenchMessageOptions.error);
            }
        });
    };

    const openExpandedEditor = () => {
        setExpanded(true);
    };

    const promptPlaceholder = ({ "image": "描述要生成的图片内容", "video": "描述要生成的视频内容", "audio": "描述要生成的音频内容", "text": "请输入你想要生成的文本内容", "editImage": "请输入你想要把这张图修改成什么", "editText": "请输入你想要将本段文本修改成什么" } as Record<string, string>)[mode === "image" && hasImageContent ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode];

    return (
        <motion.div
            key={node.id}
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={MOTION_POPOVER_SPRING}
            data-canvas-no-zoom
            className="min-w-0 origin-top rounded-2xl border p-3 shadow-2xl"
            style={{ background: theme.node.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <CanvasNodeReferenceBar nodeId={node.id} scope={ctx.scope} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} />
            <CanvasPromptChipInput
                suspended={expanded}
                value={prompt}
                references={mentionReferences}
                fileMentions={fileMentions}
                mentionRevision={mentionRevision}
                onChange={updatePrompt}
                onSubmit={submit}
                className="thin-scrollbar h-40 w-full cursor-text resize-none rounded-xl px-3 py-2 text-sm leading-5 outline-none"
                style={{ background: "transparent", color: theme.node.text }}
                placeholder={promptPlaceholder}
            />

            <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <Tooltip><TooltipTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 rounded-full" style={{ color: theme.node.text }} onClick={openExpandedEditor} aria-label="放大编辑"><Maximize2 className="size-3.5" /></Button>
                    </TooltipTrigger><TooltipContent>放大编辑</TooltipContent></Tooltip>
                    <CanvasPromptLibrary onSelect={updatePrompt} />
                    {mode === "image" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="image" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasImageSettingsPopover
                                config={config}
                                fixedRatio={fixedRatio}
                                placement="topLeft"
                                buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3"
                                onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })}
                                onConfigPatch={(patch) => {
                                    const { count, ...rest } = patch;
                                    onConfigChange(node.id, { ...rest, ...(count !== undefined ? { count: Number(count) || 1 } : {}) });
                                }}
                                onMissingConfig={() => openConfigDialog(true)}
                                onOpenChange={onImageSettingsOpenChange}
                            />
                        </>
                    ) : mode === "video" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="video" onMissingConfig={() => openConfigDialog(true)} className="min-w-0 max-w-[190px]" />
                            <CanvasVideoSettingsPopover config={config} buttonClassName="!h-10 w-full min-w-0 !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))} />
                        </>
                    ) : mode === "audio" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="audio" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasAudioSettingsPopover config={config} buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                        </>
                    ) : (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="text" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} onConfigChange={(_, value) => onConfigChange(node.id, { reasoningEffort: value })} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                        </>
                    )}
                </div>
                {mentionButton}
                <Button
                    type="button" variant={isRunning ? "destructive" : "default"}
                    className="h-10 min-w-16 shrink-0 rounded-full px-3 disabled:opacity-70"
                    disabled={isRunning ? linking : !canSubmit}
                    onClick={() => (isRunning ? void ctx.commands.execute(nodeStop, { nodeId: node.id, confirm: true }, { scope: ctx.scope }).catch(report) : submit())}
                    aria-label={isRunning ? "停止生成" : "生成"}
                    aria-description={isRunning ? undefined : priceHint}
                    title={isRunning ? undefined : priceHint}
                >
                    <span className="flex items-center gap-1.5">
                        {isRunning ? (
                            <>
                                <LoaderCircle className="size-4 animate-spin" />
                                <Square className="size-3.5 fill-current" />
                                <span className="text-xs font-medium">停止</span>
                            </>
                        ) : (
                            <>
                                {price && <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums" aria-live="polite">{price}</span>}
                                <ArrowUp className="size-4" />
                            </>
                        )}
                    </span>
                </Button>
            </div>
            <CanvasDialog title="编辑提示词" open={expanded} width={800} height={680} onClose={() => setExpanded(false)}>
                <div data-canvas-no-zoom className="canvas-prompt-expanded flex min-h-0 min-w-0 flex-1 flex-col pt-2">
                    <CanvasNodeReferenceBar nodeId={node.id} scope={ctx.scope} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={(nodeId) => { setExpanded(false); onStartReferenceSelection?.(nodeId); }} />
                    <CanvasPromptChipInput
                        value={prompt}
                        references={mentionReferences}
                        fileMentions={fileMentions}
                        mentionRevision={mentionRevision}
                        onChange={updatePrompt}
                        className="thin-scrollbar h-full w-full rounded-xl border p-4 text-[15px] leading-6 outline-none"
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text }}
                        placeholder={promptPlaceholder}
                    />
                    {mentionButton && <div className="mt-2 flex shrink-0 justify-end">{mentionButton}</div>}
                </div>
            </CanvasDialog>
        </motion.div>
    );
}

function buildNodeConfig(globalConfig: AiConfig, node: ReadonlyCanvasNode, mode: CanvasNodeGenerationMode): AiConfig {
    const model = resolveModelForCapability(globalConfig, node.metadata?.model, mode);
    return {
        ...globalConfig,
        model,
        videoModel: mode === "video" ? model : globalConfig.videoModel,
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || (mode === "video" ? globalConfig.videoSize : globalConfig.size) || defaultConfig.size,
        imageScale: mode === "image" ? resolveNodeImageScale(node.metadata, globalConfig.imageScale) : globalConfig.imageScale,
        videoSize: node.metadata?.size || globalConfig.videoSize || defaultConfig.videoSize,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: modelVideoSeconds(globalConfig, model, node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds),
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSize") return { size: value };
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    return { audioInstructions: value };
}
