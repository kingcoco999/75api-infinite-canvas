import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { denied, numberField } from "./office-ledger.mjs";
import { forCanvas } from "./video-response.mjs";

import { referenceUsage, tokenCharge, movieSeconds } from "./office-meter.mjs";
const routes = new Map([["/v1/videos","video"], ["/v1/images/generations","image"], ["/v1/images/edits","image"], ["/v1/chat/completions","text"], ["/v1/responses","text"]]);
const remotePath = /^\/v1\/videos\/([\w.:-]+)(\/content)?$/;
const validJob = id => id && /^[\w.:-]+$/.test(id) && ![".",".."].includes(id);

const clientId = job => job.channel==="75api" ? job.upstream : "office_"+job.id;
function clientVideo(payload,job,path) {
    const out=forCanvas(payload,path);
    if (job.channel==="75api" || !job.upstream) return out;
    const result=out?.data && !Array.isArray(out.data) ? out.data : out;
    for(const item of new Set([out,result])) {
        if (!item || typeof item!=="object") continue;
        if (item.id!=null) item.id=clientId(job);
        if (item.task_id!=null) item.task_id=clientId(job);
        if (item.model!=null) item.model=job.model;
    }
    return out;
}

function prepare(post, chosen, office) {
    const {metadata,body,form}=post;
    Object.assign(metadata,{channel:chosen.id,channelName:chosen.name,rawModel:chosen.raw});
    if (chosen.provider==="klong" && chosen.raw==="视频超分") {
        const clips=body.videos||body.reference_videos;
        const src=Array.isArray(clips)&&clips.length===1?clips[0]:null;
        const header=typeof src==="string" && /^data:(video\/[\w.+-]+|application\/octet-stream);base64,/i.exec(src);
        if (!header || metadata.kind!=="video" || metadata.outputs!==1) throw denied(400,"视频超分需要一段本地视频。");
        const bytes=Buffer.from(src.slice(header[0].length),"base64");
        if (!bytes.length || bytes.length>200*1024*1024) throw denied(400,"超分视频大小须在 200 MB 以内。");
        const duration=movieSeconds(src);
        metadata.seconds=duration==null?0:Math.max(1,Math.round(duration));
        metadata.resolution="";
        post.bytes=new FormData();
        post.bytes.set("model",chosen.raw);
        post.bytes.set("video",new Blob([bytes],{type:header[1]}),"input.mp4");
        post.contentType=null;
        return duration==null ? undefined : office.rate(metadata.model,"");
    }
    if (form) {
        form.set("model",chosen.raw);
        post.bytes=form;
        post.contentType=null; // fetch generates the new multipart boundary.
    } else {
        body.model=chosen.raw;
        if (chosen.provider==="klong" && metadata.kind==="video") {
            body.seconds=Number(body.seconds);
            for (const type of ["images","videos","audios"]) if (body[type]!=null) {
                if (body["reference_"+type]!=null) throw denied(400,"同一类参考素材只需传入一次。");
                body["reference_"+type]=body[type];delete body[type];
            }
            if (chosen.raw==="minimax-h3") body.resolution=({"720p":"768p","1080p":"1088p"})[metadata.resolution]||metadata.resolution;
            if(chosen.raw==="seedance2.6-flash-fixed") body.resolution="720p";
            metadata.resolution=String(body.resolution||"").toLowerCase();
        }
        if (body.stream===true && metadata.kind==="text" && Array.isArray(body.messages) && office.rate(metadata.model,"")?.unit==="tokens")
            body.stream_options={...body.stream_options,include_usage:true};
        post.bytes=Buffer.from(JSON.stringify(body));
    }
    const rule=office.rate(metadata.model,metadata.resolution);
    if (metadata.kind==="video") Object.assign(metadata,referenceUsage(body,rule));
    return rule;
}

async function submission(req, route) {
    const kind = routes.get(route);
    const task = req.headers["x-canvas-task"] || randomUUID();
    if (typeof task !== "string" || !/^[\w:-]+$/.test(task)) throw denied(400, "任务标识无效。");
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const bytes = Buffer.concat(chunks);
    const contentType = req.headers["content-type"] || "application/json";
    let body, form;
    try {
        if (/^multipart\/form-data;/i.test(contentType) && kind === "image") {
            form = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
            if (form.getAll("model").length !== 1 || form.getAll("n").length > 1) throw Error();
            body = { model: form.get("model"), n: form.get("n") };
        } else if (/^application\/json(?:;|$)/i.test(contentType)) {
            body = JSON.parse(bytes.toString());
            // Submit exactly the validated JSON so there are no ambiguous duplicate fields.
            if (!body || typeof body !== "object" || Array.isArray(body)) throw Error();
        } else throw Error();
    } catch { throw denied(400, "无法识别生成参数。"); }
    const model = body.model;
    const outputs = kind === "video" ? Number(body.n ?? 1) : 1;
    if (!Number.isSafeInteger(outputs) || outputs < 1) throw denied(400,"请核对生成数量。");
    const seconds = kind === "video" ? Number(body.seconds) * outputs : 0;
    const images = kind === "image" ? Number(body.n ?? 1) : 0;
    if (typeof model !== "string" || !model || (kind === "video" && (!Number.isSafeInteger(seconds) || seconds < 1)) ||
        (kind === "image" && (!Number.isSafeInteger(images) || images < 1))) throw denied(400, "请核对模型、张数和时长。");
    const resolution = kind==="video" ? String(body.resolution||"").toLowerCase() : "";
    if (resolution && !/^(?:\d{3,4}p|[1-8]k)$/.test(resolution)) throw denied(400,"请核对视频画质。");
    return { metadata: { task, kind, model, seconds, images, resolution, outputs }, body, form, contentType };
}

async function* observeStream(stream,result,rule,key) {
    const decoder=new TextDecoder();
    let tail="";
    for await (const chunk of stream) {
        tail+=decoder.decode(chunk,{stream:true});
        let end;
        while ((end=tail.indexOf("\n"))!==-1) {
            const line=tail.slice(0,end+1);
            tail=tail.slice(end+1);
            if (line.includes(key)) throw Error();
            if (/^data:/.test(line)) {
                let data;
                try { data=JSON.parse(line.slice(5)); } catch {}
                if (data) {
                    const {estimate,actual,basis,status}=jobData(data.response||data,true,rule);
                    if (estimate!=null) result.estimate=estimate;
                    if (actual!=null) Object.assign(result,{actual,basis});
                    if (status==="failed") result.status="failed";
                }
            }
            yield line;
        }
        if (tail.length>16*1024*1024) throw Error();
    }
    tail+=decoder.decode();
    if (tail.includes(key)) throw Error();
    if (tail) yield tail;
}

function jobData(data, synchronous, rule) {
    const job = data?.data && typeof data.data === "object" && !Array.isArray(data.data) ? data.data : data;
    const phase = String(job?.status ?? job?.state ?? "").toLowerCase();
    const upstream = String(job?.id || job?.task_id || data?.id || data?.task_id || "");
    const progress = parseFloat(job?.progress);
    const failed = !!job?.error || !!data?.error || /^(failed|error|rejected|cancelled|canceled|expired|fail)$/.test(phase);
    const result = job?.video_url || job?.result_url || job?.url || job?.output_url;
    const done = /^(completed|succeeded|success|done|finished|complete)$/.test(phase) || (!phase && result);
    const usage = job?.usage || data?.usage;
    const charge = {};
    const estimate=tokenCharge(rule,usage);
    if (estimate!=null) charge.estimate=estimate;
    if ((synchronous || failed || done) && usage?.cost != null && ["USD","$"].includes(usage.currency)) {
        try { charge.actual = numberField(usage.cost, true); charge.basis = "provider"; } catch { /* Finance reconciles unsupported units. */ }
    }
    return { status: failed ? "failed" : done ? "completed" : "running", upstream: validJob(upstream) ? upstream : undefined,
        progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : undefined, ...charge };
}
function clean(response, secret) {
    const text = JSON.stringify(response);
    if (secret && text.includes(secret)) throw denied(502, "上游响应包含受保护的凭据，已拦截。");
    return text;
}

export async function proxyGeneration(office, member, req, res, route) {
    const { ledger } = office;
    let channel,rule;
    if (!office.configured) throw denied(403, "管理后台没有配置通道密钥。");
    const live = () => {
        if (!office.active(member)) throw denied(403, "当前设备已停用。");
    };
    const responseJSON = (status, payload) => {
        const body = clean(payload, channel?.key);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(body);
    };
    live();
    let row, post, content;
    if (req.method === "GET") {
        if (route === "/v1/models") return responseJSON(200, { data: office.models(member).map(id => ({ id })) });
        const match = route.match(remotePath);
        if (!match || !validJob(match[1])) throw denied(404, "查询地址无效。");
        row = ledger.video(member.device, match[1]);
        if (!row || row.owner !== member.codeId) throw denied(404, "原任务不属于这台设备。");
        content = !!match[2];
        channel=office.resolve(row.channel);
        if(!channel) throw denied(409,"原通道已移除，无法查询本次任务。");
        route="/v1/videos/"+row.upstream+(content?"/content":"");
    } else if (req.method === "POST" && routes.has(route)) {
        post = await submission(req, route);
        live();
        const { model, task, kind } = post.metadata;
        const previous = ledger.request(member.device, task);
        if (previous && previous.owner === member.codeId && previous.model === model && previous.upstream && previous.kind === "video" && kind === "video") {
            return responseJSON(200, { id: clientId(previous) });
        }
        if (!office.managed(member) || !office.models(member).includes(model)) throw denied(403, "该设备或模型未获授权。");
        const chosen=office.route(model);
        channel=chosen && office.resolve(chosen.id);
        if(!channel) throw denied(403,"所选通道不可用。");
        rule=prepare(post,chosen,office);
        row = ledger.reserve(member, post.metadata, office.policy(member), rule);
    } else throw denied(404, "不支持的接口。");

    const headers = { authorization: "Bearer " + channel.key, accept: req.headers.accept || "*/*" };
    if (post?.contentType) headers["content-type"] = post.contentType;
    const controller = new AbortController();
    res.once("close", () => { if (!res.writableEnded) controller.abort(); });
    const mark = patch => ledger.update(row.id, patch);
    try {
        const response = await office.fetch(channel.root + route, { method: req.method, headers, body: post?.bytes,
            redirect: "manual", signal: controller.signal });
        const statusCode = response.status;
        live();
        if (content && statusCode >= 300 && statusCode < 400) {
            const target = response.headers.get("location");
            if (!target || !/^https:\/\//i.test(target) || target.includes(channel.key)) throw Error();
            const asset = await office.fetch(target, { redirect: "error", signal: controller.signal });
            if (!asset.ok) throw Error();
            res.writeHead(200, { "content-type": asset.headers.get("content-type") || "video/mp4" });
            await pipeline(asset.body, res);
            return;
        }
        if (!response.ok) {
            if (post) mark({ status: statusCode >= 400 && statusCode < 500 && statusCode !== 408 ? "refused" : "uncertain", statusCode });
            if (statusCode === 429 || statusCode === 503) res.setHeader("retry-after", response.headers.get("retry-after") || "");
            return responseJSON(statusCode < 400 ? 502 : statusCode, { error: { message: channel.name+" 请求未完成（HTTP " + statusCode + "）" } });
        }
        const type = response.headers.get("content-type") || "";
        if (content || type.includes("text/event-stream")) {
            res.writeHead(200, { "content-type": type || "application/octet-stream" });
            const bill={status:"completed",statusCode};
            await pipeline(content?response.body:observeStream(response.body,bill,rule,channel.key), res);
            if (post) mark(bill);
            return;
        }
        const payload = await response.json();
        const result = jobData(payload, row.kind !== "video",rule);
        if (row.kind !== "video") {
            result.status = result.status === "failed" ? "failed" : "completed";
            delete result.upstream;
        } else if (post && !result.upstream && result.status === "running") result.status = "uncertain";
        if (!post) delete result.upstream;
        mark({ ...result, statusCode });
        responseJSON(statusCode, row.kind==="video"?clientVideo(payload,ledger.get(row.id),route):payload);
    } catch (error) {
        if (post) mark({ status: "uncertain" });
        if (res.headersSent) return res.destroy();
        if (error.status) throw error;
        throw denied(502, post ? "未能确认 "+channel.name+" 是否受理，请先核对任务，避免重复扣费。" : "无法查询原任务，请稍后重试。");
    }
}
