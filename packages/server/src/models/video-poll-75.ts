import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { ModelErrorCode } from "@infinite-canvas/shared/model-http";
import type { executeModel } from "./execute.js";

const temporary = new Set<ModelErrorCode>([
    "MODEL_NETWORK", "MODEL_TIMEOUT", "MODEL_BUSY", "MODEL_BAD_GATEWAY", "MODEL_LIMITED", "MODEL_RESULT_MISSING",
]);

function logPoll(event: string, attempt: number, code: string) {
    const file = process.env.CANVAS75_POLL_LOG;
    if (!file) return;
    const safeCode = /^[A-Z_]{1,60}$/.test(code) ? code : "UNSPECIFIED";
    try {
        appendFileSync(file, `${new Date().toISOString()} ${event} ${attempt} ${safeCode}\n`);
    } catch { /* 诊断日志不可写时继续查询。 */ }
}

type PollOptions = {
    signal: AbortSignal;
    query: () => ReturnType<typeof executeModel>;
    sleep?: typeof delay;
    now?: () => number;
    report?: typeof logPoll;
};

// 只在已保存上游编号后调用。每次恢复查询都有新的等待窗口，不能重新提交生成。
export async function waitFor75Video({ query, signal, sleep = delay, now = Date.now, report = logPoll }: PollOptions) {
    const deadline = now() + 60 * 60 * 1000;
    let failures = 0;
    for (let attempt = 0; now() < deadline; attempt++) {
        signal.throwIfAborted();
        let wait = attempt < 12 ? 3000 : attempt < 48 ? 6000 : 15000;
        try {
            const result = await query();
            if (typeof result === "object" && "collection" in result) return result;
            failures = 0;
        } catch (error) {
            if (signal.aborted) throw error;
            const code = error instanceof Error && "code" in error ? error.code : undefined;
            if (typeof code !== "string" || !temporary.has(code as ModelErrorCode) || ++failures > 6) {
                report("stopped", attempt + 1, typeof code === "string" ? code : "UNSPECIFIED");
                throw error;
            }
            wait = Math.max(wait, Math.min(60000, 5000 * 2 ** (failures - 1)), code === "MODEL_LIMITED" ? 30000 : 0);
            report("retry", attempt + 1, code);
        }
        const remaining = deadline - now();
        if (remaining > 0) await sleep(Math.min(wait, remaining), undefined, { signal });
    }
    report("limit", 0, "POLL_WINDOW_ENDED");
    return null;
}
