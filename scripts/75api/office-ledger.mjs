import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export const denied = (status, message) => Object.assign(Error(message), { status });
const multiplier = 1_000_000;
const amount = value => value == null ? null : value / multiplier;
const capFields = ["dayCalls", "monthCalls", "daySeconds", "monthSeconds", "dayMoney", "monthMoney"];
const nowDay = (time) => {
    const d = new Date(time);
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
};
export function numberField(value, money = false) {
    if (value == null || value === "") return null;
    if (!(money ? /^\d+(?:\.\d{1,6})?$/ : /^\d+$/).test(String(value))) throw denied(400, "请填写非负数。单价和金额最多保留六位小数。");
    const n = Math.round(Number(value) * (money ? multiplier : 1));
    if (!Number.isSafeInteger(n)) throw denied(400, "数值超出可记账范围。");
    return n;
}
export function policyFields(data) {
    const out = {};
    for (const key of capFields) out[key] = numberField(data[key], key.endsWith("Money"));
    return { ...out, managed: data.managed !== false };
}
export function publicPolicy(policy = {}) {
    return { ...policy, dayMoney: amount(policy.dayMoney), monthMoney: amount(policy.monthMoney) };
}
export function rateFields(data) {
    if (!["call", "second", "image"].includes(data.unit)) throw denied(400, "请选择计费单位。");
    const resolution = String(data.resolution ?? "").trim().toLowerCase();
    if (resolution && !/^(?:\d+p|[1-8]k)$/.test(resolution)) throw denied(400, "请填写画质（如 720p）或留空匹配所有画质。");
    return { unit: data.unit, resolution, price: numberField(data.price, true), enabled: data.enabled !== false, source: "custom" };
}
export function quote(rule, request) {
    if (!rule || rule.price == null || (rule.resolution && rule.resolution !== request.resolution)) return null;
    if ((rule.unit === "second" && request.kind !== "video") || (rule.unit === "image" && request.kind !== "image"))
        throw denied(400, "计费单位与当前模型类型不匹配，请联系管理员。");
    if (rule.unit === "tokens") return null; // Calculated from the response's token counts.
    const count = rule.unit === "second" ? request.seconds : rule.unit === "image" ? request.images : request.outputs ?? 1;
    if (rule.refPrice && request.refSeconds == null) return null;
    const price = request.hasVideo && rule.withVideo!=null ? rule.withVideo : rule.price;
    const cost = Math.round(price*count + (rule.refPrice||0)*(request.refSeconds||0)*(request.outputs||1));
    if (!Number.isSafeInteger(cost) || count <= 0) throw denied(400, "用量无效，无法计算费用。");
    return cost;
}

const publicRow = row => ({
    id: row.id, owner: row.owner, label: row.label, started: row.started, updated: row.updated,
    kind: row.kind, model: row.model, resolution: row.resolution, seconds: row.seconds, images: row.images, status: row.status,
    estimate: amount(row.estimate), actual: amount(row.actual), basis: row.basis, progress: row.progress,
    origin: row.origin, channel:row.channel, channelName:row.channelName, rawModel:row.rawModel || row.model,
    refSeconds:row.refSeconds, statusCode: row.statusCode, day: row.day,
});

export class Ledger {
    constructor(file, changed, clock = Date.now) {
        this.db = new DatabaseSync(file);
        this.clock = clock;
        this.changed = changed;
        this.db.exec([
            "PRAGMA journal_mode=WAL",
            "CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, device TEXT NOT NULL, label TEXT NOT NULL, request TEXT NOT NULL, origin TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL, resolution TEXT, seconds INTEGER NOT NULL, images INTEGER NOT NULL, status TEXT NOT NULL, progress REAL, estimate INTEGER, actual INTEGER, basis TEXT, upstream TEXT, statusCode INTEGER, UNIQUE(device, request))",
            "CREATE INDEX IF NOT EXISTS owner_day ON jobs(owner, day)",
            "CREATE INDEX IF NOT EXISTS owned_remote ON jobs(device, upstream)",
            "UPDATE jobs SET status='uncertain' WHERE status='submitting'",
        ].join(";"));
        const columns = new Set(this.db.prepare("PRAGMA table_info(jobs)").all().map(r=>r.name));
        for(const [name,type] of [["channel","TEXT DEFAULT '75api'"],["channelName","TEXT DEFAULT '75API'"],["rawModel","TEXT"],["refSeconds","REAL"]]) {
            if(!columns.has(name)) this.db.exec("ALTER TABLE jobs ADD COLUMN "+name+" "+type);
        }
    }
    close() { this.db.close(); }
    get(id) { return this.db.prepare("SELECT * FROM jobs WHERE id=?").get(id); }
    request(device, request) { return this.db.prepare("SELECT * FROM jobs WHERE device=? AND request=?").get(device, request); }
    video(device, id) {
        if (/^office_[a-f0-9-]{36}$/.test(id)) {
            const job=this.get(id.slice(7));
            if (job?.device===device && job.kind==="video" && job.origin==="office" && job.upstream) return job;
        }
        return this.db.prepare("SELECT * FROM jobs WHERE device=? AND upstream=? AND origin='office' AND channel='75api' AND kind='video'").get(device,id);
    }
    usage(owner, day = nowDay(this.clock()), combined = false) {
        const sum = (period) => this.db.prepare("SELECT COUNT(*) calls, COALESCE(SUM(seconds),0) seconds, COALESCE(SUM(images),0) images, COALESCE(SUM(COALESCE(actual,estimate)),0) money, COALESCE(SUM(actual),0) actual, COUNT(*) FILTER (WHERE actual IS NULL AND estimate IS NOT NULL) estimated, COUNT(*) FILTER (WHERE actual IS NULL AND estimate IS NULL) unknown FROM jobs WHERE owner=? AND (origin='office' OR (?=1 AND origin='local' AND (status='completed' OR actual>0))) AND day LIKE ? AND (status != 'refused' OR actual > 0) AND (status != 'failed' OR actual IS NULL OR actual > 0)").get(owner, Number(combined), period);
        return { day: sum(day), month: sum(day.slice(0, 7) + "%") };
    }
    summary(owner, combined = false) {
        const usage = this.usage(owner, undefined, combined);
        for (const row of Object.values(usage)) {
            row.money = amount(row.money);
            row.actual = amount(row.actual);
        }
        return usage;
    }
    recent() { return this.db.prepare("SELECT * FROM jobs ORDER BY started DESC, rowid DESC").all().map(publicRow); }

    // Personal usage is tied to the authenticated activation. It can never reserve
    // managed quota. Quoting is done here, not by the employee's computer.
    localEstimate(row, rates) {
        if(row.status !== "completed")return null;
        const rate=rates(row.model,row.resolution);
        if(!rate)return null;
        try { return quote(rate,row); }
        catch { return null; } // Incorrect/missing rate or duration stays unpriced.
    }
    priceLegacy(rates) {
        const rows=this.db.prepare("SELECT * FROM jobs WHERE origin='local' AND status='completed' AND actual IS NULL AND estimate IS NULL AND basis IS NULL").all();
        const save=this.db.prepare("UPDATE jobs SET estimate=?,basis=? WHERE id=?");
        for(const row of rows){
            const estimate=this.localEstimate(row,rates);
            save.run(estimate,estimate==null?"unknown":"estimate",row.id);
        }
    }
    importLocal(member, items, rates) {
        if (!Array.isArray(items) || items.length > 16) throw denied(400, "生成记录格式有误。");
        const accepted = [];
        const insert = this.db.prepare("INSERT INTO jobs (id,owner,device,label,request,origin,started,updated,day,kind,model,resolution,seconds,images,status,estimate,actual,basis) VALUES(?,?,?,?,?,'local',?,?,?,?,?,?,?,?,?,?,?,?)");
        const addCharge=this.db.prepare("UPDATE jobs SET updated=?,actual=?,basis='reported' WHERE id=? AND actual IS NULL");
        let changed = false;
        this.db.exec("BEGIN IMMEDIATE");
        try {
            for (const item of items) {
                const { id, started, kind, model, resolution, seconds, images, status, outputs=1 } = item ?? {};
                if (typeof id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
                    || !Number.isSafeInteger(started) || started < (member.redeemed || 1) || started > this.clock()+60000
                    || typeof model !== "string" || !model.trim() || model.length > 200 || /[\x00-\x1f|]|^sk-/i.test(model)
                    || typeof resolution !== "string" || !/^(?:\d{3,4}p)?$/.test(resolution)
                    || !["video","image","text"].includes(kind) || !["completed","failed","interrupted","cancelled"].includes(status)
                    || ![seconds,images,outputs].every(n=>Number.isInteger(n) && n>=0 && n<=86400) || outputs<1
                    || (kind!=="video" && (seconds!==0 || outputs!==1)) || (kind!=="image" && images!==0)) continue;
                const request = "local." + member.codeId + "." + id;
                let actual=null;
                if(item.actual!=null && ["USD","$"].includes(item.currency)){
                    try { actual=numberField(item.actual,true); } catch { /* Leave as an estimate. */ }
                }
                const previous=this.request(member.device,request);
                if(previous){
                    if(previous.origin!=="local" || previous.owner!==member.codeId || previous.model!==model || previous.kind!==kind)continue;
                    if(actual!=null && previous.actual==null && previous.basis!=="manual"){
                        addCharge.run(this.clock(),actual,previous.id);
                        changed=true;
                    }
                } else {
                    const estimate=this.localEstimate({model,kind,resolution,seconds,images,outputs,status},rates);
                    insert.run(randomUUID(),member.codeId,member.device,member.name,request,
                        started,this.clock(),nowDay(started),kind,model,resolution,seconds,images,status,estimate,actual,
                        actual!=null?"reported":estimate!=null?"estimate":"unknown");
                    changed=true;
                }
                accepted.push(id);
            }
            this.db.exec("COMMIT");
        } catch (error) { this.db.exec("ROLLBACK"); throw error; }
        if (changed) this.changed();
        return { accepted };
    }

    // All reservations are synchronous inside one SQLite write transaction. Uncertain
    // submissions retain their reservation until reconciled, never triggering a second POST.
    reserve(member, request, policy, rate, origin = "office") {
        const time = this.clock(), day = nowDay(time);
        const id = randomUUID();
        const { task, kind, model, seconds, images } = request;
        const estimate = quote(rate, request);
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const earlier = this.request(member.device, task);
            if (earlier) throw denied(409, "任务已登记，请查询原任务，不要重复提交。");
            if (origin === "office") {
                const usage = this.usage(member.codeId, day);
                for (const [period, limits] of Object.entries(usage)) {
                    const money = policy[period+"Money"];
                    if (money != null && (estimate == null || limits.unknown)) throw denied(409, "金额额度已启用，存在未定价任务。请先补充计费设置或核账。");
                    for (const [metric, used, add] of [["Calls", limits.calls, 1], ["Seconds", limits.seconds, seconds], ["Money", limits.money, estimate]]) {
                        const limit = policy[period + metric];
                        if (limit != null && used + add > limit) {
                            const name = { Calls: "次数", Seconds: "视频秒数", Money: "金额" }[metric];
                            throw denied(429, "超出" + (period === "day" ? "今日" : "本月") + name + "额度，未提交生成。");
                        }
                    }
                }
            }
            this.db.prepare("INSERT INTO jobs (id,owner,device,label,request,origin,started,updated,day,kind,model,resolution,seconds,images,status,estimate) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
                .run(id,member.codeId,member.device,member.name,task,origin,time,time,day,kind,model,request.resolution || "",seconds,images,"submitting",estimate);
            this.db.prepare("UPDATE jobs SET channel=?,channelName=?,rawModel=?,refSeconds=? WHERE id=?")
                .run(request.channel||"75api",request.channelName||"75API",request.rawModel||model,request.refSeconds??null,id);
            this.db.exec("COMMIT");
        } catch (error) { this.db.exec("ROLLBACK"); throw error; }
        this.changed();
        return this.get(id);
    }

    update(id, patch) {
        const prev = this.get(id);
        if (!prev) return;
        const updates = { ...prev };
        for (const key of ["status", "upstream", "progress", "statusCode", "actual", "basis", "estimate"]) {
            if (patch[key] !== undefined) updates[key] = patch[key];
        }
        if (prev.basis === "manual" && patch.basis !== "manual") { updates.actual = prev.actual; updates.basis = prev.basis; }
        if (["completed", "failed", "refused"].includes(prev.status) && patch.status && patch.status !== prev.status)
            updates.status = prev.status;
        if (["status","progress","actual","basis","statusCode","upstream","estimate"].every(key => updates[key] === prev[key])) return;
        this.db.prepare("UPDATE jobs SET updated=?,status=?,upstream=?,progress=?,statusCode=?,actual=?,basis=?,estimate=? WHERE id=?")
            .run(this.clock(), updates.status, updates.upstream, updates.progress, updates.statusCode, updates.actual, updates.basis, updates.estimate, id);
        this.changed();
    }
    reconcile(id, cost) {
        const job = this.get(id);
        if (!job) throw denied(404, "任务不存在。");
        const actual = numberField(cost, true);
        if (actual === null) throw denied(400, "请填写平台实际扣费，未扣费填 0。");
        this.update(id, { actual, basis: "manual", ...(job.status === "uncertain" ? { status: actual ? "completed" : "refused" } : {}) });
    }
}
