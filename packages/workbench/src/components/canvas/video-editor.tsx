import { useEffect, useRef, useState } from "react";
import { ArrowUp, FileVideo, Film, LoaderCircle, Scissors, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { encodeGroupModel, findGroupModel, getModelConfigIssue, modelVideoSeconds, useConfigStore, useEffectiveConfig } from "@workbench/stores/use-config-store";
import { parseVideoResolution } from "@workbench/lib/media-size";
import { costText, errorText, estimate, useStudio, type StudioProject } from "@workbench/lib/canvas/studio";
import { editContext, prepareTake, saveCut, type ReferenceMode, type VideoTarget } from "@workbench/lib/canvas/video-edit";
import { renderCut, type Cut } from "@workbench/lib/canvas/video-edit-media";
import { CanvasDialog } from "./canvas-dialog";
import { CanvasSegments } from "./canvas-segments";
import { VideoEditTimeline } from "./video-edit-timeline";

const names = { retake: "局部重拍", edit: "视频编辑", merge: "合成原片" };
const modes = {
    video: "视频参考 · 发送静音选段", frames: "首尾帧 · 发送两张图", first: "首帧 · 发送一张图",
    images: "沿用原参考图", text: "纯文字 · 不发送媒体",
};
type Props = { target: VideoTarget; onClose: () => void };
type Media = Awaited<ReturnType<typeof editContext>>;
const round = (v: number) => Math.round(v * 1000) / 1000;

export default function VideoEditor({ target, onClose }: Props) {
    const project = useStudio(state => state.project);
    const [data, setData] = useState<Media>();
    const [error, setError] = useState("");
    useEffect(() => {
        if (!project) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([project.session.signal, controller.signal]);
        void editContext(project, target, signal).then(context => {
            if (!signal.aborted) setData(context);
        }).catch(e => { if (!signal.aborted) setError(errorText(e)); });
        return () => controller.abort();
    }, [project, target]);

    return <CanvasDialog title={names[target.mode]} open onClose={onClose} width={1060}>
        {error ? <p role="alert" className="py-6 text-sm">{error}</p> : data && project ?
            <Editor project={project} data={data} target={target} onClose={onClose} /> :
            <div className="grid h-48 place-items-center"><LoaderCircle className="animate-spin" aria-label="读取视频" /></div>}
    </CanvasDialog>;
}

function Editor({ project, data, target, onClose }: Props & { project: StudioProject; data: Media }) {
    const { source, original, images, stored } = data;
    const { mode } = target;
    const theme = canvasThemes[useThemeStore(s => s.theme)];
    const config = useEffectiveConfig();
    const profile = useStudio(s => s.profile);
    const [duration, setDuration] = useState(0);
    const [cut, setCut] = useState<Cut>(stored ?? { start: 0, end: 0 });
    const [input, setInput] = useState<ReferenceMode>("video");
    const [withImages, setWithImages] = useState(false);
    const [prompt, setPrompt] = useState("");
    const [model, setModel] = useState(() => {
        const old = findGroupModel(config, source.metadata?.model ?? "");
        return old?.model?.capability === "video" ? encodeGroupModel(old.group.id, old.model.name) : config.videoModel;
    });
    const [quality, setQuality] = useState(() => parseVideoResolution(source.metadata?.vquality ?? config.vquality));
    const [keepAudio, setKeepAudio] = useState(true);
    const [file, setFile] = useState<File>();
    const [result, setResult] = useState<Blob>();
    const [compare, setCompare] = useState<"before" | "after">("after");
    const [busy, setBusy] = useState("");
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState("");
    const work = useRef<AbortController | null>(null);
    useEffect(() => () => work.current?.abort(), []);

    const replacement = data.take ?? file;
    const models = config.channels.flatMap(c => c.groups.flatMap(g => g.models
        .filter(m => m.capability === "video")
        .map(m => ({
            id: encodeGroupModel(g.id, m.name),
            name: /^75api$/i.test(c.name.trim()) ? m.name : c.name + " · " + m.name,
        }))));
    const length = round(cut.end - cut.start);
    const seconds = modelVideoSeconds(config, model, String(Math.ceil(length)));
    const quote = estimate({ ...config, model, vquality: quality, videoSeconds: seconds }, profile);
    const issue = getModelConfigIssue(config, model);
    const blocked = issue || quote.disabled || !models.some(m => m.id === model);
    const mismatch = input === "video" && /无视频参考/.test(quote.model);
    const valid = duration > 0 && length > 0 && cut.start >= 0 && cut.end <= duration;
    const refs = input === "images" || (input === "video" && withImages) ? images : [];
    const field = "w-full rounded-lg border bg-transparent px-2.5 py-2 outline-offset-2";
    const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs hover:bg-current/5 disabled:opacity-40";
    const primary = "inline-flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2.5 font-medium disabled:opacity-45";
    const action = { background: theme.node.text, color: theme.node.panel };
    const selectStyle = { background: theme.node.panel, borderColor: theme.toolbar.border };

    function run(label: string, fn: (signal: AbortSignal) => Promise<void>) {
        if (work.current || !valid) return;
        const controller = new AbortController();
        work.current = controller;
        const signal = AbortSignal.any([controller.signal, project.session.signal]);
        setError(""); setBusy(label); setProgress(0);
        void fn(signal).catch(e => { if (!signal.aborted) setError(errorText(e)); }).finally(() => {
            work.current = null;
            if (!signal.aborted) setBusy("");
        });
    }
    function save(merged: boolean) {
        run(merged ? "保存合成结果" : "截取片段", async signal => {
            const blob = merged ? result! : await renderCut(original, cut, undefined, keepAudio, signal, setProgress);
            const title = source.title.replace(/\.[a-z0-9]+$/i, "") + (merged ? " · 合成" : " · " + cut.start + "–" + cut.end + " 秒");
            await saveCut(project, source, blob, title, signal);
            if (!signal.aborted) { toast.success("已另存为新视频节点。"); onClose(); }
        });
    }
    function preview() {
        if (!replacement) return;
        run("本地合成", async signal => {
            const blob = await renderCut(original, cut, replacement, keepAudio, signal, setProgress);
            signal.throwIfAborted();
            setCompare("after"); setResult(blob);
        });
    }
    function submit() {
        if (mode === "merge" || blocked || mismatch || !prompt.trim()) return;
        run("准备重拍素材", async signal => {
            const take = await prepareTake(project, source, {
                mode, input, model, prompt, source: original, cut, quality, seconds, images: refs,
            }, signal, setProgress);
            signal.throwIfAborted();
            const id = take.output.id;
            const latest = useConfigStore.getState().config;
            if (findGroupModel(latest, model)?.model?.capability !== "video" || getModelConfigIssue(latest, model)) {
                throw Error("模型配置已变化，已保留准备好的节点，未提交生成。");
            }
            project.focus(id);
            // The regular canvas task owns polling, cancellation and recovery after the editor closes.
            const job = project.generate(id, take.prompt);
            onClose();
            void job.then(() => {
                if (project.session.signal.aborted) return;
                const node = project.session.getSnapshot().nodes.find(n => n.id === id);
                if (node?.metadata?.status === "success") toast.success("片段已生成，选中它并点击「合成原片」即可对比。");
            }).catch(e => { if (!project.session.signal.aborted) toast.error(errorText(e)); });
        });
    }

    return <div className="space-y-3 text-sm" style={{ color: theme.node.text }}>
        <p className="truncate text-xs opacity-65" title={source.title}>{source.title} · 原片始终保留</p>
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_310px]">
            <div className={busy ? "pointer-events-none min-w-0" : "min-w-0"} inert={!!busy}>
                <VideoEditTimeline original={original} preview={compare === "after" ? result : undefined}
                    duration={duration} cut={cut} readOnly={!!stored || !!result}
                    onDuration={time => {
                        setDuration(time);
                        if (!stored) setCut({ start: 0, end: mode === "retake" ? Math.min(5, time) : time });
                    }}
                    onChange={next => { setError(""); setCut(next); }} />
            </div>
            <fieldset disabled={!!busy} className="flex min-w-0 flex-col gap-3 md:border-l md:pl-5" style={{ borderColor: theme.toolbar.border }}>
                {replacement ? <>
                    <h3 className="flex items-center gap-2 font-medium"><Film size={17} />替换选段</h3>
                    <p className="break-all text-xs opacity-75">{file?.name ?? target.node.title}</p>
                    <p className="text-xs leading-5 opacity-75">替换画面按选区时长变速，画幅不同时居中裁切。{cut.area ? "仅替换框内画面。" : "选区外沿用原画面。"}合成会重新编码视频。</p>
                    {result && <CanvasSegments block label="对比播放" value={compare} onChange={setCompare}
                        options={[{ label: "原片", value: "before" }, { label: "合成预览", value: "after" }]} />}
                    {file && <button className={secondary} onClick={() => { setFile(undefined); setResult(undefined); setError(""); }}>取消导入，返回编辑</button>}
                </> : <>
                    <label className="space-y-1.5"><span className="block text-xs font-medium">视频模型</span>
                        <select className={field} style={selectStyle} value={model} onChange={e => setModel(e.target.value)}>
                            {!models.some(m => m.id === model) && <option value={model}>请选择可用模型</option>}
                            {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </select>
                    </label>
                    <div className="flex gap-2">
                        <select className={field + " min-w-0 flex-1"} aria-label="输入方式" style={selectStyle} value={input}
                            onChange={e => setInput(e.target.value as ReferenceMode)}>
                            {Object.entries(modes).map(([k, title]) => <option key={k} value={k} disabled={k === "images" && !images.length}>{title}</option>)}
                        </select>
                        <select className="rounded-lg border px-2" aria-label="画质" style={selectStyle}
                            value={quality} onChange={e => setQuality(e.target.value)}>
                            {[...new Set(["480", "720", "1080", quality])].map(q => <option value={q} key={q}>{q}p</option>)}
                        </select>
                    </div>
                    {input === "video" && images.length > 0 && <label className="flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={withImages} onChange={e => setWithImages(e.target.checked)} />同时发送原节点连接的 {images.length} 张参考图
                    </label>}
                    <div className="flex items-center justify-between text-xs">
                        <span>{mode === "edit" ? "修改要求" : "重拍提示词"}</span>
                        {data.prompt && <button className="underline underline-offset-2" onClick={() => setPrompt(v => [v, data.prompt].filter(Boolean).join("\n"))}>插入原提示词</button>}
                    </div>
                    <textarea className={field + " thin-scrollbar min-h-24 flex-1 resize-none overflow-x-hidden wrap-anywhere leading-6"}
                        aria-label="提示词" rows={5} value={prompt} onChange={e => setPrompt(e.target.value)}
                        placeholder={mode === "edit" ? "例如，把桌上的碗换成白瓷碗，保留光线和人物动作。" : "描述这几秒应该发生什么，例如右手拿起筷子，手指自然握紧。"} />
                    <p className="text-xs leading-5 opacity-70">
                        {input === "video" ? "通过当前通道的视频参考发送选段，实际编辑能力取决于模型。" :
                            "按所选输入重新生成画面，无法保证与原片动作完全一致。"}
                        {cut.area && "固定框仅限制本地合成范围，不跟踪物体。"}
                    </p>
                </>}
                <div className="mt-auto space-y-2">
                    <label className="flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={keepAudio} onChange={e => { setKeepAudio(e.target.checked); setResult(undefined); }} />
                        <Volume2 size={15} />合成和截取时保留原声
                    </label>
                    {error && <p role="alert" className="break-words text-xs text-destructive">{error}</p>}
                    {duration > 0 && !valid && <p role="alert">选区超出原片，请重新选择。</p>}
                    {busy ? <div role="status" className="space-y-2 py-2 text-xs">
                        <div className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" />{busy}{progress > 0 && " " + Math.round(progress * 100) + "%"}</div>
                        {progress > 0 && <progress value={progress} max={1} className="h-1 w-full" />}
                    </div> : replacement ? <>
                        <button className={primary} style={action} disabled={!valid} onClick={result ? () => save(true) : preview}>
                            <Film size={16} />{result ? "另存完整视频" : "预览合成效果"}
                        </button>
                        {result && !stored && <button className={secondary} onClick={() => setResult(undefined)}>调整选区</button>}
                    </> : <>
                        {blocked || mismatch ? <p className="text-xs text-destructive">{mismatch ? "该模型不接收视频，请切换输入方式。" : issue?.message || "请先选择已启用的视频模型。"}</p> :
                            <p className="text-xs leading-5 opacity-75">预计生成 {seconds} 秒 · {quote.resolution} · {costText(quote.amount)}
                                {Number(seconds) !== length && "，合成时适配 " + length + " 秒"}。{input === "video" && "视频参考可能另计费，"}以通道结算为准。</p>}
                        <button className={primary} style={action} disabled={!valid || !!blocked || mismatch || !prompt.trim()} onClick={submit}>
                            <ArrowUp size={16} />{mode === "edit" ? "生成编辑片段" : "开始重拍"}
                        </button>
                        <p className="text-center text-xs opacity-65">生成后选中新片段，点击「合成原片」</p>
                    </>}
                </div>
            </fieldset>
        </div>
        {!stored && !file && <div className="flex flex-wrap items-center gap-2 border-t pt-2" style={{ borderColor: theme.toolbar.border }}>
            <span className="mr-auto text-xs opacity-60">本地剪辑 · 无需模型</span>
            <button disabled={!valid || !!busy} className={secondary} onClick={() => save(false)}><Scissors size={15} />截取为新节点</button>
            <label className={secondary + " relative cursor-pointer focus-within:ring-1"}><FileVideo size={15} />导入替换片段
                <input type="file" accept="video/*" disabled={!valid || !!busy} className="absolute inset-0 w-full cursor-pointer opacity-0"
                    onChange={e => { setFile(e.target.files?.[0]); setError(""); }} />
            </label>
        </div>}
    </div>;
}
