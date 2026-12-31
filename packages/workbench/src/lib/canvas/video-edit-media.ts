import {
    ALL_FORMATS, BlobSource, BufferTarget, CanvasSink, Conversion, Input, Mp4OutputFormat, Output,
    QUALITY_HIGH, VideoSampleSink, type VideoSample,
} from "mediabunny";

export type Area = { x: number; y: number; width: number; height: number };
export type Cut = { start: number; end: number; area?: Area };

const open = (blob: Blob) => new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });

async function videoTrack(input: Input) {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw Error("本机无法解码这段视频，请换用可播放的 H.264 视频。");
    return track;
}

export async function drawStrip(blob: Blob, canvas: HTMLCanvasElement, signal: AbortSignal) {
    const input = open(blob);
    try {
        const track = await videoTrack(input);
        const first = await track.getFirstTimestamp(), length = await track.computeDuration() - first;
        const count = Math.max(1, Math.round(canvas.clientWidth / 78));
        const w = 156, h = 96;
        canvas.width = count * w;
        canvas.height = h;
        const context = canvas.getContext("2d")!;
        const sink = new CanvasSink(track, { width: w, height: h, fit: "cover" });
        const times = Array.from({ length: count }, (_, i) => first + length * (i + .5) / count);
        let i = 0;
        for await (const frame of sink.canvasesAtTimestamps(times)) {
            signal.throwIfAborted();
            if (frame) context.drawImage(frame.canvas, i * w, 0);
            i++;
        }
    } finally { input.dispose(); }
}

// Take the last clean frame before the selection and the first clean frame after it.
export async function boundaryFrames(blob: Blob, cut: Cut, both: boolean, signal: AbortSignal) {
    const input = open(blob);
    try {
        const track = await videoTrack(input);
        const sink = new VideoSampleSink(track);
        const first = await track.getFirstTimestamp();
        const last = await track.computeDuration();
        const times = [Math.max(first, cut.start - 0.000001)];
        if (both) times.push(Math.min(last, Math.max(first, cut.end)));
        const frames: Blob[] = [];
        for (const time of times) {
            signal.throwIfAborted();
            let frame = await sink.getSample(time);
            if (!frame) throw Error("无法读取选区边界画面，请移动时间点。");
            // A time between frames resolves to the preceding one, which is inside the cut at the right edge.
            if (frames.length && frame.timestamp < cut.end && frame.timestamp + frame.duration < last) {
                const after = await sink.getSample(frame.timestamp + frame.duration + 0.000001);
                if (after) { frame.close(); frame = after; }
            }
            try {
                const canvas = document.createElement("canvas");
                canvas.width = frame.displayWidth;
                canvas.height = frame.displayHeight;
                frame.draw(canvas.getContext("2d")!, 0, 0);
                frames.push(await new Promise<Blob>((resolve, reject) =>
                    canvas.toBlob(value => value ? resolve(value) : reject(Error("无法保存参考帧。")), "image/png")));
            } finally { frame.close(); }
        }
        return frames;
    } finally { input.dispose(); }
}

// Decode the replacement in presentation order. The source determines frame timestamps and audio.
async function compositor(input: Input, { start, end, area }: Cut, signal: AbortSignal) {
    const track = await videoTrack(input);
    const first = await track.getFirstTimestamp();
    const duration = await track.computeDuration() - first;
    if (!(duration > 0 && Number.isFinite(duration))) throw Error("替换片段时长无效。");
    const stream = new VideoSampleSink(track).samples();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    let current: VideoSample | undefined, next: VideoSample | undefined;
    let finished = false;
    return {
        async process(source: VideoSample) {
            signal.throwIfAborted();
            if (source.timestamp < start || source.timestamp >= end) return source;
            const time = first + (source.timestamp - start) * duration / (end - start);
            while (!finished && (!next || next.timestamp <= time)) {
                if (next) { current?.close(); current = next; next = undefined; }
                const item = await stream.next();
                if (item.done) finished = true;
                else next = item.value;
            }
            const frame = current ?? next;
            if (!frame) throw Error("替换片段没有可用画面。");
            if (canvas.width !== source.displayWidth) canvas.width = source.displayWidth;
            if (canvas.height !== source.displayHeight) canvas.height = source.displayHeight;
            const { width, height } = canvas;
            ctx.save();
            if (area) {
                source.draw(ctx, 0, 0);
                ctx.beginPath();
                ctx.rect(area.x * width, area.y * height, area.width * width, area.height * height);
                ctx.clip();
            }
            frame.drawWithFit(ctx, { fit: "cover" });
            ctx.restore();
            return canvas;
        },
        get applied() { return !!(current || next); },
        async close() {
            current?.close();
            next?.close();
            await stream.return?.();
        },
    };
}

export async function renderCut(
    blob: Blob, cut: Cut, replacement: Blob | undefined, keepAudio: boolean,
    signal: AbortSignal, progress: (fraction: number) => void,
) {
    if (!(cut.start >= 0 && cut.end > cut.start && Number.isFinite(cut.end))) throw Error("请选择有效时间范围。");
    signal.throwIfAborted();
    const input = open(blob), insert = replacement && open(replacement);
    let mixer: Awaited<ReturnType<typeof compositor>> | undefined;
    try {
        const track = await videoTrack(input);
        if (cut.start >= await track.computeDuration()) throw Error("选区不在原视频内。");
        if (insert) mixer = await compositor(insert, cut, signal);
        const target = new BufferTarget();
        const conversion = await Conversion.init({
            input, output: new Output({ format: new Mp4OutputFormat(), target }),
            tracks: "primary",
            trim: insert ? { start: 0 } : { start: cut.start, end: cut.end },
            video: {
                codec: "avc", quality: QUALITY_HIGH, allowTransformationMetadata: false,
                forceTranscode: true, process: mixer?.process,
            },
            audio: { discard: !keepAudio },
            showWarnings: false,
        });
        if (!conversion.isValid || conversion.discardedTracks.some(t => t.reason !== "discarded_by_user")) {
            throw Error("本机无法按当前格式合成 MP4，请检查 H.264 编码支持或改用静音输出。");
        }
        const cancel = () => { void conversion.cancel().catch(() => {}); };
        conversion.onProgress = progress;
        signal.throwIfAborted();
        signal.addEventListener("abort", cancel, { once: true });
        try { await conversion.execute(); }
        finally { signal.removeEventListener("abort", cancel); }
        signal.throwIfAborted();
        if (mixer && !mixer.applied) throw Error("选区内没有完整视频帧，请扩大选区。");
        if (!target.buffer?.byteLength) throw Error("未生成有效的 MP4。");
        return new Blob([target.buffer], { type: "video/mp4" });
    } finally {
        try { await mixer?.close(); }
        finally { insert?.dispose(); input.dispose(); }
    }
}
