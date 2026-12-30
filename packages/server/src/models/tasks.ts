import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ModelExecutionError, type LocalModelRequest, type ModelTaskTarget, type ModelTask, type ModelErrorCode } from "@infinite-canvas/shared/model-http";
import type { ModelCallUpstream } from "@infinite-canvas/shared/model-calls";
import type { FsStorage } from "../storage/fs-storage.js";
import { logger } from "../utils/logger.js";
import { toModelError } from "@infinite-canvas/model-runtime/execute";
import { executeModel, type RemoteVideo } from "./execute.js";
import { waitFor75Video } from "./video-poll-75.js";

type LocalUsage = { owner: string; id: string; seconds: number; resolution: string; images: number };
type TaskRecord = { snapshot: ModelTask; fingerprint: string; remote?: RemoteVideo; awaitingChannel?: boolean; localUsage?: LocalUsage; managedOwner?: string };
type Worker = { controller: AbortController; started: Promise<void>; done: Promise<void> };

// 从既有视频查询中只提取状态与百分比。轮询的请求头、链接和响应不进入快照。
function videoProgress(entry: ModelCallUpstream, previous?: ModelTask["videoProgress"]): ModelTask["videoProgress"] {
    if (entry.error || !entry.status || entry.status < 200 || entry.status >= 300) return previous;
    const object = (value: unknown): value is Record<string, unknown> =>
        !!value && typeof value === "object" && !Array.isArray(value);
    const root = entry.response;
    if (!object(root)) return previous;
    const job = object(root.data) ? root.data : root;
    const raw = job.progress ?? job.progress_percent ?? job.percentage ?? root.progress;
    const value = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*\d+(?:\.\d+)?\s*%?\s*$/.test(raw)
        ? parseFloat(raw) : NaN;
    const status = job.status ?? job.state;
    const valid = Number.isFinite(value) && value >= 0 && value <= 100;
    if (!valid && typeof status !== "string") return previous;
    // 接口返回 100 时，文件可能还在取回或写盘。最后一步交给画布成功挂载视频时完成。
    const percent = valid ? Math.max(previous?.percent ?? 0, Math.min(99, Math.floor(value))) : previous?.percent;
    const phase = value === 100 || /^(completed|succeeded|success|done|finished|complete)$/i.test(String(status)) ? "saving"
        : !percent && /^(queued|waiting|in_queue|submitted)$/i.test(String(status)) ? "queued" : "generating";
    return { phase, percent };
}

/** 页面展示用的错误码与模型服务说明。 */
export function modelErrorInfo(error: unknown): { code: ModelErrorCode; message?: string } {
    const mapped = toModelError(error);
    const { code, detail } = mapped instanceof ModelExecutionError ? mapped : new ModelExecutionError("MODEL_FAILED");
    logger.warn("Model execution failed", { name: error instanceof Error ? error.name : "Error", code });
    return { code, message: detail };
}

export class ModelTasks {
    personalOwner?: string;
    managedOwner?: string;
    private personalJobs = new Map<string, string>();
    async hasPersonalWork(owner: string) {
        await this.ready;
        for (const [key, id] of this.personalJobs)
            if (id === owner && (this.workers.has(key) || this.waiting.has(key))) return true;
        return false;
    }
    private readonly pending = new Map<string, { owner: string; key: string }>();
    private rememberUsage(record: TaskRecord) {
        const info = record.localUsage;
        if (info && ["completed", "failed", "cancelled", "interrupted"].includes(record.snapshot.status))
            this.pending.set(info.id, { owner: info.owner, key: record.snapshot.taskId });
    }
    // Use the task itself as a durable outbox. Never send task contents or provider identifiers.
    async pendingUsage(owner: string) {
        await this.ready;
        const items = [];
        for (const [id, entry] of this.pending) {
            if (entry.owner !== owner || this.workers.has(entry.key)) continue;
            const row = (await this.storage.read<TaskRecord>("task", entry.key))?.value;
            if (row?.localUsage?.id !== id || row.localUsage.owner !== owner) continue;
            const { seconds, resolution, images } = row.localUsage;
            const { createdAt, action, model, status } = row.snapshot;
            // The desktop joins the local receipt by hash and strips this field
            // before sending a report. Never include task inputs or remote IDs.
            const remoteHash = row.remote?.upstreamId ? createHash("sha256").update(row.remote.upstreamId).digest("hex") : undefined;
            const submission = row.snapshot.upstream?.find(e => e.method === "POST" && /^http:\/\/127\.0\.0\.1:17575\/v1\/(?:videos|images\/(?:edits|generations))$/.test(e.url));
            const body = submission?.body as { n?: number; seconds?: number; resolution?: string } | undefined;
            const response = submission?.response as { usage?: { cost?: number | string; currency?: string } } | undefined;
            const usage = action === "image" ? response?.usage : undefined;
            const receipt = usage && (usage.currency === "USD" || usage.currency === "$") && /^\d+(?:\.\d{1,6})?$/.test(String(usage.cost))
                ? { actual: Number(usage.cost), currency: usage.currency } : {};
            const count = (n: unknown, fallback: number) => Number.isSafeInteger(Number(n)) && Number(n) > 0 && Number(n) <= 86400 ? Number(n) : fallback;
            const outputs = action === "video" ? count(body?.n, 1) : 1;
            items.push({ id, started: createdAt, kind: action, model, status, remoteHash, outputs, ...receipt,
                seconds: action === "video" ? count(body?.seconds, seconds) * outputs : 0,
                resolution: action === "video" && typeof body?.resolution === "string" && /^\d{3,4}p$/i.test(body.resolution) ? body.resolution.toLowerCase() : resolution,
                images: action === "image" ? count(body?.n, images) : 0 });
            if (items.length === 16) break;
        }
        return items;
    }
    async confirmUsage(owner: string, ids: string[]) {
        for (const id of ids) {
            const entry = this.pending.get(id);
            if (!entry || entry.owner !== owner || this.workers.has(entry.key)) continue;
            const row = (await this.storage.read<TaskRecord>("task", entry.key))?.value;
            if (row?.localUsage?.id !== id || row.localUsage.owner !== owner) continue;
            delete row.localUsage;
            await this.storage.save("task", entry.key, row, "models");
            this.pending.delete(id);
        }
    }
    private readonly waiting = new Set<string>();
    private channelOnline = process.env.CANVAS75_STUDIO !== "1";
    private channelEpoch = 0;
    private workers = new Map<string, Worker>();
    private opening = new Map<string, Promise<ModelTask>>();
    private closing = false;
    private writeFailures = new Set<string>();
    private observers = new Map<string, Set<() => void>>();
    readonly ready: Promise<void>;

    constructor(private storage: FsStorage) {
        this.ready = this.restore();
    }

    private wake(taskId: string) {
        for (const notify of this.observers.get(taskId) ?? []) notify();
    }

    private async restore() {
        for (const row of await this.storage.list("task")) {
            if (!row.value) continue;
            const record = row.value as TaskRecord;
            this.rememberUsage(record);
            if (record.localUsage && record.remote && (record.awaitingChannel || record.snapshot.status === "running"))
                this.personalJobs.set(record.snapshot.taskId, record.localUsage.owner);
            const { status, code } = record.snapshot;
            if (record.remote && !record.remote.channelFingerprint && (status === "running" || status === "paused")) {
                if (status !== "paused" || code !== "MODEL_LOCAL_VIDEO_CONNECTION_UNVERIFIED") await this.storage.save("task", row.key, { ...record, snapshot: { ...record.snapshot, status: "paused", code: "MODEL_LOCAL_VIDEO_CONNECTION_UNVERIFIED", updatedAt: Date.now(), revision: randomUUID() } }, "models");
                continue;
            }
            if (record.snapshot.status === "paused" && record.awaitingChannel && record.remote) this.waiting.add(record.snapshot.taskId);
            if (record.snapshot.status !== "running") continue;
            if (record.remote && process.env.CANVAS75_STUDIO === "1") {
                this.waiting.add(record.snapshot.taskId);
                await this.storage.save("task", row.key, { ...record, awaitingChannel: true, snapshot: { ...record.snapshot, status: "paused", code: "MODEL_TASK_PAUSED", revision: randomUUID() } }, "models");
            }
            else if (record.remote) this.launch(record);
            else {
                record.snapshot = { ...record.snapshot, status: "interrupted", code: "MODEL_TASK_INTERRUPTED", updatedAt: Date.now(), revision: randomUUID() };
                await this.storage.save("task", row.key, record, "models");
                this.rememberUsage(record);
            }
        }
    }

    channelUnavailable() {
        this.personalOwner = undefined;
        this.managedOwner = undefined;
        this.channelOnline = false;
        this.channelEpoch++;
    }

    // Desktop restores the credential vault and office route after the host has bound its port.
    // Resume only known upstream jobs. Never repeat a generation POST after a restart.
    async channelReady() {
        await this.ready;
        if (this.closing) return;
        this.channelOnline = true;
        for (const id of [...this.waiting]) {
            if (!this.channelOnline || this.closing) break;
            const record = (await this.storage.read<TaskRecord>("task", id))?.value;
            if (record?.managedOwner && record.managedOwner !== this.managedOwner) continue;
            if (record?.localUsage && record.localUsage.owner !== this.personalOwner) continue;
            if (!this.waiting.delete(id)) continue;
            try { await this.resume(id); }
            catch (error) {
                if (!(error instanceof ModelExecutionError && error.code === "MODEL_TASK_MISSING")) {
                    this.waiting.add(id);
                    throw error;
                }
            }
        }
    }

    async overview() {
        await this.ready;
        return (await this.storage.list("task")).filter(row => row.value).map(row => {
            const { snapshot, remote } = row.value as TaskRecord;
            const { taskId, action, status, model, target, code, message, createdAt, updatedAt } = snapshot;
            return { taskId, action, status, model, target, code, message, createdAt, updatedAt, canResume: !!remote?.channelFingerprint && status === "paused" };
        }).sort((a, b) => b.createdAt - a.createdAt);
    }

    async submit(taskId: string, request: LocalModelRequest, target?: ModelTaskTarget): Promise<ModelTask> {
        await this.ready;
        if (this.closing) throw new ModelExecutionError("MODEL_UNAVAILABLE");
        if (request.action === "video-query") throw new ModelExecutionError("MODEL_CONFIG_MISSING");
        const fingerprint = createHash("sha256").update(JSON.stringify([request, target])).digest("hex");
        const opening = this.opening.get(taskId);
        if (opening) await opening;
        const action = request.action;
        const create = async () => {
            const existing = await this.storage.read<TaskRecord>("task", taskId);
            if (existing?.value) {
                if (existing.value.fingerprint !== fingerprint) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
                return existing.value.snapshot;
            }
            const createdAt = Date.now();
            const snapshot: ModelTask = { taskId, action, status: "running", model: request.call.model, target, createdAt, updatedAt: createdAt, revision: randomUUID() };
            const record: TaskRecord = { snapshot, fingerprint };
            if (this.managedOwner && request.call.groupId === "local-75api-models") record.managedOwner = this.managedOwner;
            if (this.personalOwner && request.call.groupId === "local-75api-models" && (action === "video" || action === "image")) {
                const options = request.options ?? {};
                const fixed = request.call.model.match(/(?:^|-)(480|720|1080)p(?:-|$)/i);
                const quality = fixed?.[1] || String(options.resolution || "").match(/^(\d{3,4})p?$/)?.[1] || "720";
                const count = (value: unknown, fallback: number) => Number.isSafeInteger(Number(value)) && Number(value) > 0 && Number(value) <= 86400 ? Number(value) : fallback;
                const id = createHash("sha256").update("canvas75-usage:" + taskId).digest("hex").slice(0, 32)
                    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
                record.localUsage = { owner: this.personalOwner, id, seconds: action === "video" ? count(options.seconds, 6) : 0,
                    resolution: action === "video" ? quality + "p" : "", images: action === "image" ? count(options.count ?? options.n, 1) : 0 };
            }
            await this.storage.save("task", taskId, record, "models");
            this.launch(record, request);
            return snapshot;
        };
        const pending = create();
        this.opening.set(taskId, pending);
        try { return await pending; } finally { if (this.opening.get(taskId) === pending) this.opening.delete(taskId); }
    }

    private launch(record: TaskRecord, request?: LocalModelRequest) {
        const { taskId } = record.snapshot;
        const active = this.workers.get(taskId);
        if (active || this.closing) return active?.started;
        if (record.localUsage) this.personalJobs.set(taskId, record.localUsage.owner);
        const controller = new AbortController();
        const { signal } = controller;
        const save = async (patch: Partial<ModelTask>) => {
            const snapshot = { ...record.snapshot, ...patch, updatedAt: Date.now(), revision: randomUUID() };
            await this.storage.save("task", taskId, { ...record, snapshot }, "models");
            record.snapshot = snapshot;
            this.rememberUsage(record);
            this.wake(taskId);
        };
        delete record.awaitingChannel;
        const started = request ? Promise.resolve() : save({ status: "running", code: undefined, message: undefined });
        const run = async () => {
            let pendingWrite = Promise.resolve();
            let queryEpoch = this.channelEpoch;
            let desktopVideo = false;
            let latestText = record.snapshot.text;
            // 只保存提交阶段的请求，后续查询不写入任务记录。
            const upstream: ModelCallUpstream[] = [];
            const onText = (text: string) => {
                latestText = text;
                pendingWrite = pendingWrite.then(async () => {
                    if (latestText !== record.snapshot.text) await save({ text: latestText });
                });
                void pendingWrite.catch(() => {});
            };
            try {
                await started;
                if (request) {
                    const result = await executeModel(this.storage, request, signal, onText, { taskId, onUpstream: (entry) => upstream.push(entry) });
                    await pendingWrite;
                    if (typeof result === "object" && "upstreamId" in result) {
                        record.remote = result;
                        const initial = upstream.reduce<ModelTask["videoProgress"]>((last, entry) => videoProgress(entry, last), undefined);
                        await save({ upstream, videoProgress: initial ?? { phase: "generating" } });
                    } else {
                        if (typeof result === "object" && "pending" in result) throw new ModelExecutionError("MODEL_RESULT_MISSING");
                        await save({ status: "completed", result, upstream });
                        return;
                    }
                }
                const remote = record.remote!;
                desktopVideo = process.env.CANVAS75_STUDIO === "1" && !!remote.upstreamId && !!remote.channelFingerprint &&
                    remote.call.groupId === "local-75api-models" && remote.call.scriptId === "canvas75-video-v1";
                const query = async () => {
                    queryEpoch = this.channelEpoch;
                    if (desktopVideo && !this.channelOnline) throw new ModelExecutionError("MODEL_TASK_PAUSED");
                    const previous = record.snapshot.videoProgress;
                    let next = previous;
                    const result = await executeModel(this.storage, { action: "video-query", call: remote.call }, signal, onText, {
                        taskId, remote, onUpstream: (entry) => {
                            const prior = next;
                            next = videoProgress(entry, prior);
                            // /content 下载可能耗时几分钟，先发出状态，不能等 executeModel 返回再显示。
                            if (next?.phase === "saving" && prior?.phase !== "saving") {
                                const downloading = next;
                                pendingWrite = pendingWrite.then(() => save({ videoProgress: downloading }));
                                void pendingWrite.catch(() => {});
                            }
                        },
                    });
                    await pendingWrite;
                    const saved = record.snapshot.videoProgress;
                    if (typeof result === "object" && "pending" in result && next &&
                        (next.phase !== saved?.phase || next.percent !== saved?.percent)) {
                        await save({ videoProgress: next });
                    }
                    return result;
                };
                if (remote.call.groupId === "local-75api-models" && remote.call.scriptId === "canvas75-video-v1") {
                    const result = await waitFor75Video({ query, signal });
                    await save(result ? { status: "completed", result } : { status: "paused", code: "MODEL_TASK_PAUSED" });
                    return;
                }
                for (let attempt = 0; attempt < 120; attempt++) {
                    signal.throwIfAborted();
                    const result = await query();
                    if (typeof result === "object" && "collection" in result) {
                        await save({ status: "completed", result });
                        return;
                    }
                    if (attempt < 119) await delay(2500, undefined, { signal });
                }
                await save({ status: "paused", code: "MODEL_TASK_PAUSED" });
            } catch (error) {
                await pendingWrite.catch(() => {});
                if (signal.aborted) {
                    if (this.closing && record.remote) return;
                    await save(this.closing ? { status: "interrupted", code: "MODEL_TASK_INTERRUPTED" } : { status: "cancelled", code: "MODEL_TASK_CANCELLED" });
                } else {
                    const { code, message } = modelErrorInfo(error);
                    // 仅恢复已拿到上游编号、且查询期间本地通道确实断开的任务。
                    // 账号本身鉴权失败、连接指纹变更、手动取消、正常超时均不自动重试。
                    const lostChannel = desktopVideo && (!this.channelOnline || queryEpoch !== this.channelEpoch || (record.managedOwner && this.managedOwner !== record.managedOwner)) &&
                        (code === "MODEL_TASK_PAUSED" || code === "MODEL_AUTH" || code === "MODEL_NETWORK" ||
                         (code === "MODEL_VIDEO_CONNECTION_CHANGED" && !!record.managedOwner && !this.managedOwner) ||
                         code === "MODEL_TIMEOUT" || code === "MODEL_BAD_GATEWAY" || code === "MODEL_CONFIG_MISSING");
                    if (lostChannel) {
                        record.awaitingChannel = true;
                        await save({ status: "paused", code: "MODEL_TASK_PAUSED", message: undefined });
                        if (signal.aborted || this.closing) return;
                        this.waiting.add(taskId);
                        // 可能在保存暂停状态时已经重连。等本次 worker 释放后仅查询原视频。
                        if (this.channelOnline) {
                            void this.channelReady().catch(() => logger.warn("Video resume deferred until channel is ready"));
                        }
                        return;
                    }
                    const pauseCode = code === "MODEL_VIDEO_CONNECTION_CHANGED" || code === "MODEL_LOCAL_VIDEO_CONNECTION_UNVERIFIED" ? code : "MODEL_TASK_PAUSED";
                    await save(record.remote && code !== "MODEL_TASK_FAILED" ? { status: "paused", code: pauseCode, message: undefined } : { status: "failed", code, message, ...(request && { upstream }) });
                }
            }
        };
        const done = run().catch((error) => {
            this.writeFailures.add(taskId);
            this.wake(taskId);
            this.storage.notifyTask(taskId);
            logger.error("Task could not be saved", { taskId, error });
        }).finally(() => {
            this.workers.delete(taskId);
            if (!this.waiting.has(taskId)) this.personalJobs.delete(taskId);
        });
        this.workers.set(taskId, { controller, started, done });
        return started;
    }

    async read(taskId: string, after: string | undefined, signal: AbortSignal): Promise<ModelTask> {
        await this.ready;
        // 先订阅再读，终态即使恰好写在两者之间也不会漏掉。
        let wake!: () => void;
        const changed = new Promise<void>((resolve) => { wake = resolve; });
        const observers = this.observers.get(taskId) ?? new Set();
        this.observers.set(taskId, observers);
        observers.add(wake);
        signal.addEventListener("abort", wake, { once: true });
        try {
            signal.throwIfAborted();
            const row = await this.storage.read<TaskRecord>("task", taskId);
            if (!row?.value) throw new ModelExecutionError("MODEL_TASK_MISSING");
            if (this.writeFailures.has(taskId)) throw new ModelExecutionError("MODEL_UNAVAILABLE");
            const task = row.value.snapshot;
            if (task.status !== "running" || task.revision !== after) return task;
            await changed;
            signal.throwIfAborted();
            if (this.writeFailures.has(taskId)) throw new ModelExecutionError("MODEL_UNAVAILABLE");
            const latest = await this.storage.read<TaskRecord>("task", taskId);
            if (!latest?.value) throw new ModelExecutionError("MODEL_TASK_MISSING");
            return latest.value.snapshot;
        } finally {
            observers.delete(wake);
            if (!observers.size) this.observers.delete(taskId);
            signal.removeEventListener("abort", wake);
        }
    }

    async resume(taskId: string) {
        await this.ready;
        const row = await this.storage.read<TaskRecord>("task", taskId);
        if (!row?.value) throw new ModelExecutionError("MODEL_TASK_MISSING");
        if (row.value.snapshot.status === "paused" && row.value.remote?.channelFingerprint) {
            await this.workers.get(taskId)?.done;
            const latest = await this.storage.read<TaskRecord>("task", taskId);
            if (latest?.value?.snapshot.status === "paused") {
                this.waiting.delete(taskId);
                await this.launch(latest.value);
            }
        }
    }

    async cancel(taskId: string) {
        await this.ready;
        await this.opening.get(taskId);
        this.waiting.delete(taskId);
        const worker = this.workers.get(taskId);
        worker?.controller.abort();
        await worker?.done;
        if (!worker || !this.workers.has(taskId)) {
            this.waiting.delete(taskId);
            this.personalJobs.delete(taskId);
            const record = (await this.storage.read<TaskRecord>("task", taskId))?.value;
            if (record?.snapshot.status === "paused" && !this.workers.has(taskId)) {
                delete record.awaitingChannel;
                const snapshot = { ...record.snapshot, status: "cancelled", code: "MODEL_TASK_CANCELLED", updatedAt: Date.now(), revision: randomUUID() };
                await this.storage.save("task", taskId, { ...record, snapshot }, "models");
                this.rememberUsage({ ...record, snapshot });
                this.wake(taskId);
            }
        }
    }

    async close() {
        this.closing = true;
        await this.ready;
        await Promise.allSettled(this.opening.values());
        for (const worker of this.workers.values()) worker.controller.abort();
        await Promise.allSettled([...this.workers.values()].map((worker) => worker.done));
    }
}
