import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:https";
import { once } from "node:events";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { linkedDevices } from "./canvas-codes.mjs";
import { jsonBody, signalDashboard } from "./team-admin.mjs";
import { Ledger, denied, policyFields, publicPolicy, rateFields } from "./office-ledger.mjs";
import { officeCertificate, sealWindows, unsealWindows } from "./protect.mjs";
import { proxyGeneration } from "./office-proxy.mjs";
import { migrate, routing, channelChange, saveModelLayout, interval } from "./office-channels.mjs";
import { findRate, priceDefaults, publicRates } from "./office-prices.mjs";
import { OfficeAssets } from "./office-assets.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const valid = v => typeof v === "string" && /^[\da-f]{64}$/.test(v);
const onLan = ip => /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
const empty = () => ({ rates: priceDefaults(), disabled: [], policies: {}, catalog: [], shared: true });
async function optional(path) {
    try { return await readFile(path,"utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
}
export function officeError(res, send, e) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    const status = e.status || (e.code === "ENOENT" ? 404 : e instanceof SyntaxError ? 400 : 500);
    const message = e.status ? e.message : status === 404 ? "记录不存在。" : "管理服务未能完成操作，请检查网络和本机存储。";
    if (status === 401 || status === 403) res.setHeader("x-canvas-access", "denied");
    return send(status, { message, error: { message } });
}
export async function openOffice(home, team, fetcher = fetch) {
    const file = join(home, "office.json");
    const signing = join(home, "receipt.dpapi");
    const tls = await officeCertificate(join(home,"office-tls.dpapi"));
    let raw = await optional(signing);
    if (!raw) {
        const { privateKey } = generateKeyPairSync("ed25519");
        raw = await sealWindows(privateKey.export({ format:"pem", type:"pkcs8" }));
        await writeFile(signing, raw, { mode:0o600, flag:"wx" });
    }
    const signer = createPrivateKey(await unsealWindows(raw));
    const publicKey = createPublicKey(signer).export({format:"pem", type:"spki"});
    let config = JSON.parse(await optional(file) || "null") || empty();
    let keys = await migrate(config), index = routing(config,keys);
    const changed = () => signalDashboard(team);
    const ledger = new Ledger(join(home,"office.sqlite"), changed);
    // The HTTPS office client authenticates separately from the legacy team stream.
    // Only an opaque revision is sent here. The current policy is read via /profile.
    let revision=randomUUID();
    const waiting=new Set();
    function watchProfile(res,send,previous) {
        if(previous!==revision)return send(200,{revision});
        function release(){
            clearTimeout(timer);
            waiting.delete(finish);
            res.off("close",release);
        }
        function finish(){
            release();
            if(!res.destroyed && !res.writableEnded)send(200,{revision});
        }
        const timer=setTimeout(finish,24000);
        waiting.add(finish);
        res.once("close",release);
    }
    const notify = (actor, event) => {
        revision=randomUUID();
        for(const finish of waiting) finish();
        team.audit(actor,event);
        for (const client of team.clients ?? []) client.res.write('{"event":"policy"}\n');
        changed();
    };
    const assets = new OfficeAssets(join(home,"assets"), notify);
    const active = m => linkedDevices(team).some(other => other.active && other.key === m.key);
    // Existing per-person caps remain in force. All activations use the office key.
    const policy = m => ({ ...(config.policies[m.codeId] || policyFields({})), managed:true });
    const managed = () => true;
    const models = () => index.enabledModels;
    const service = { fetch:fetcher, get configured(){return keys.size>0;}, ledger, active, managed, models, policy,
        resolve:id=>index.resolve(id), route:model=>index.routes.get(model),
        rate:(model, resolution) => findRate(index.rates,model,resolution) };
    const legacyRate=(model,resolution)=>findRate(config.rates,model,resolution);
    ledger.priceLegacy(legacyRate);
    const credentials = ledger.db;
    credentials.exec("CREATE TABLE IF NOT EXISTS credentials(owner TEXT, device TEXT, fingerprint TEXT, PRIMARY KEY(owner,device))");
    function authorize(req) {
        const auth = req.headers.authorization?.match(/^Bearer ([a-f0-9]{32})~([a-f0-9]{64})$/);
        const member = auth && linkedDevices(team).find(m => m.active && m.codeId === auth[1]);
        if (member) {
            const proof = credentials.prepare("SELECT fingerprint FROM credentials WHERE owner=? AND device=?").get(member.codeId, member.device);
            if (proof && proof.fingerprint === digest("canvas75-office:" + auth[2])) return member;
        }
        throw denied(401,"设备未激活或已被停用。");
    }
    function grant(row, input) {
        if (!valid(input.nonce) || !valid(input.fingerprint)) return {};
        const device = row.device.slice(0,32);
        credentials.prepare("INSERT OR IGNORE INTO credentials VALUES(?,?,?)").run(row.id,device,input.fingerprint);
        const registered = credentials.prepare("SELECT fingerprint FROM credentials WHERE owner=? AND device=?").get(row.id,device);
        if (input.fingerprint !== registered.fingerprint) return { conflict:true };
        const payload = JSON.stringify({ id:row.id, device:row.device, label:row.label, certificate:tls.certificate,
            nonce:input.nonce, fingerprint:input.fingerprint, issued:Date.now() });
        return { grant:{ payload, publicKey, signature:sign(null,Buffer.from(payload),signer).toString("base64") } };
    }
    function profile(member) {
        const names=managed(member)?models():[];
        return { revision, name:member.name, reportFrom:member.redeemed, usageVersion:2, managed:managed(member), configured:keys.size>0, models:names,
            modelLayout:names.map(name=>index.layout.get(name)),
            disabled:config.disabled, rates:publicRates(Object.fromEntries(Object.entries(index.rates).filter(([k])=>index.catalog.includes(k.split("|")[0])))), policy:publicPolicy(policy(member)), usage:ledger.summary(member.codeId) };
    }
    function dashboard() {
        return { shared:true, configured:keys.size>0, disabled:config.disabled, models:index.catalog, enabledModels:models(), channels:index.channels, layoutVersion:index.layoutVersion, rates:publicRates(index.rates),
            rules:team.codes.map(m => ({ id:m.id, label:m.label, active:m.active, deleted:!!m.deleted, policy:publicPolicy(policy({codeId:m.id})), usage:ledger.summary(m.id), combined:ledger.summary(m.id,true) })),
            jobs:ledger.recent() };
    }
    let updating = false;
    async function update(body) {
        if (updating) throw denied(409,"其他配置正在保存，请稍后重试。");
        updating = true;
        try {
            const next = structuredClone(config);
            next.shared = true;
            const nextKeys=new Map(keys);
            let event, result;
            if (["connect","sync","syncAuto","group","addModels","channel","removeChannel"].includes(body.action)) {
                result=await channelChange(next,nextKeys,fetcher,body);
                event=result.event;
            } else if (body.action==="modelLayout") {
                saveModelLayout(next,index,body);
                event="更新画布模型排序与分类";
            } else if (body.action==="addListed") {
                if (!Array.isArray(body.models)||!body.models.length) throw denied(400,"请先选择要添加的模型。");
                const remaining=new Set(body.models);
                for(const c of index.channels){
                    const names=c.items.filter(i=>!i.added&&remaining.delete(i.model)).map(i=>i.name);
                    if(names.length)await channelChange(next,nextKeys,fetcher,{action:"addModels",id:c.id,models:names});
                }
                if(remaining.size)throw denied(409,"模型目录已变化，请刷新后重新选择。");
                event="跨通道添加画布模型";
            } else if (body.action === "bulkModels") {
                // A single saved policy and one notification for all affected channels.
                const available = new Map();
                for (const channel of index.channels) {
                    for (const item of channel.items) if (item.added) available.set(item.model,channel.name);
                }
                if (typeof body.enabled!=="boolean" || !Array.isArray(body.models) || !body.models.length ||
                    body.models.some(model=>!available.has(model))) throw denied(409,"模型目录已更新，请刷新后再操作。");
                const blocked=new Set(next.disabled), affected=new Set();
                let count=0;
                for (const model of new Set(body.models)) {
                    if (blocked.has(model)!==body.enabled) continue;
                    if (body.enabled) blocked.delete(model); else blocked.add(model);
                    affected.add(available.get(model));
                    count++;
                }
                if (!count) return {count};
                next.disabled=[...blocked];
                result={count};
                event=(body.enabled?"批量启用":"批量停用")+" "+count+" 个模型 · "+[...affected].join("、");
            } else if (body.action === "policy") {
                const code = team.codes.find(r => r.id === body.id && !r.deleted);
                if (!code) throw denied(404,"请选择成员。");
                next.policies[code.id] = policyFields({...body,managed:true});
                event = "更新托管额度 · " + code.label;
            } else if (body.action === "rate" || body.action === "removeRate" || body.action === "model") {
                const model = String(body.model ?? "").trim();
                if (!model || /[\r\n|]/.test(model) || Object.hasOwn(Object.prototype,model) || /^sk-/i.test(model)) throw denied(400,"请输入有效的模型 ID。");
                if (body.action === "model") {
                    const blocked = new Set(next.disabled);
                    if (body.enabled) blocked.delete(model); else blocked.add(model);
                    next.disabled = [...blocked];
                    event = (body.enabled ? "启用模型 · " : "停用模型 · ") + model;
                } else {
                    const rate = rateFields(body);
                    const name = model + (rate.resolution ? "|" + rate.resolution : "");
                    if (body.action === "removeRate") delete next.rates[name];
                    else next.rates[name] = rate;
                    event = "修改参考价格 · " + model;
                }
            } else if (body.action === "reconcile") {
                ledger.reconcile(body.id, body.cost);
                team.audit("管理员","核对实际扣费 · " + body.id);
                return;
            } else throw denied(400,"不支持此操作。");
            const refreshed=routing(next,nextKeys);
            next.catalog=refreshed.catalog;
            await writeFile(file + ".part",JSON.stringify(next),{mode:0o600});
            await rename(file + ".part",file);
            keys=nextKeys; config=next; index=refreshed;
            notify(body.action==="syncAuto"?"系统":"管理员",event);
            return result;
        } finally { updating = false; }
    }
    async function admin(req, res, route, send, session) {
        try {
            if (route.startsWith("/assets")) return await assets.serve(req,res,route,send,null,()=>team.sessions.has(session));
            if (route === "" && req.method === "GET") return send(200,dashboard());
            if (route === "" && req.method === "POST") {
                const body = await jsonBody(req);
                if (!team.sessions.has(session)) throw denied(401,"管理员未登录。");
                const result=await update(body);
                return send(200, {ok:true,...result});
            }
            return send(404);
        } catch(e){ return officeError(res,send,e); }
    }
    async function listen(address, port = 17480, track = handler => handler) {
        const server = createServer({ pfx:tls.pfx, passphrase:"" }, track(async(req,res) => {
            res.setHeader("Cache-Control","no-store");
            res.setHeader("X-Content-Type-Options","nosniff");
            const send=(status,value)=>{ res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(value)); };
            try {
                if (req.headers.origin || req.headers.host !== address + ":" + server.address().port ||
                    (address === "127.0.0.1" ? req.socket.remoteAddress !== address : !onLan(req.socket.remoteAddress))) return send(403,{});
                const member = authorize(req);
                if (req.url === "/profile" && req.method === "GET") return send(200,profile(member));
                const watch=req.method==="GET" && /^\/profile\/watch\/([0-9a-f-]{36})$/.exec(req.url);
                if (watch) return watchProfile(res,send,watch[1]);
                if (req.url === "/usage" && req.method === "POST") {
                    const chunks = [];
                    let length = 0;
                    for await (const chunk of req) {
                        length += chunk.length;
                        if (length > 32768) throw denied(413,"生成记录过大。");
                        chunks.push(chunk);
                    }
                    let body;
                    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
                    catch { throw denied(400,"生成记录格式有误。"); }
                    if (!active(member)) return send(401,{});
                    return send(200,ledger.importLocal(member,body?.items,legacyRate));
                }
                if (req.url.startsWith("/assets")) return await assets.serve(req,res,req.url,send,member.name,()=>active(member));
                if (req.url.startsWith("/v1/")) return await proxyGeneration(service,member,req,res,req.url);
                return send(404,{});
            } catch(e){ return officeError(res,send,e); }
        }));
        server.listen(port,address);
        await once(server,"listening");
        return server;
    }
    async function syncDue() {
        if (updating) return;
        for (const c of config.channels) {
            if (!c.enabled || c.archived || Date.now()-(c.attempt||0)<(c.error?15*60*1000:interval)) continue;
            try { await update({action:"syncAuto",id:c.id}); }
            catch { /* Busy or offline. Retry on the next pass without replacing a good catalog. */ }
        }
    }
    const timer=setInterval(syncDue,60000);
    timer.unref();
    const startup=setTimeout(syncDue,3000);
    startup.unref();
    const close=ledger.close.bind(ledger);
    ledger.close=()=>{clearInterval(timer);clearTimeout(startup);close();};
    return { grant, listen, admin, ledger, dashboard, publicKey,
        revoke(id) { credentials.prepare("DELETE FROM credentials WHERE owner=?").run(id); } };
}
