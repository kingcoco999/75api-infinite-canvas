import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { mergeLicense } from "./cloud-admin.mjs";

const token = () => randomBytes(16).toString("hex");
const digest = value => createHash("sha256").update(value).digest("hex");
const hashPattern = /^[a-f0-9]{64}$/;
export function createCode(label) {
    const code = "75-" + randomBytes(12).toString("hex").toUpperCase().match(/.{4}/g).join("-");
    return { id: token(), label, code, issued: Date.now(), active: true };
}
export async function getCodes(file) {
    try {
        const records = JSON.parse(await readFile(file, "utf8"));
        if (!Array.isArray(records) || records.some(r => !r.id || !r.code || typeof r.active !== "boolean")) throw new Error("激活码文件异常");
        return records;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return [];
    }
}
export function listCodes(team) {
    return (team.codes ?? []).filter(row=>!row.deleted).map(({ id, label, code, active, issued, device, redeemed, cloud, expires, seen }) =>
        ({ id, label, suffix: code.slice(-4), active, issued, bound: !!device, device: device?.slice(0, 8), redeemed, cloud, expires, seen }));
}

// Separate snapshot owners for each installation. A reissued license must not give a
// new machine access to the previous machine's files.
export function linkedDevices(team, withArchive = false) {
    return (team.codes ?? []).flatMap(row => {
        if (row.deleted && !withArchive) return [];
        const devices = new Set(withArchive ? row.previousDevices : []);
        if (row.device) devices.add(row.device);
        return [...devices].map(device => ({
            name: row.label, device: device.slice(0, 32), codeId: row.id,
            key: digest("canvas75-share:" + row.id + ":" + device).slice(0, 32),
            active: !row.deleted && row.active && (!row.expires || row.expires>Date.now()) && device === row.device,
            removed: !!row.deleted || device !== row.device,
            version: row.version || "", redeemed: row.redeemed,
        }));
    });
}

async function save(team, records, actor, event, send, value = { ok: true }) {
    if (team.writingCodes) return send(409);
    team.writingCodes = true;
    try {
        await writeFile(team.codeFile + ".part", JSON.stringify(records), { mode: 0o600 });
        await rename(team.codeFile + ".part", team.codeFile);
        for (const previous of team.codes) {
            if (previous.device && !records.some(r => r.id === previous.id && r.device === previous.device)) team.office?.revoke(previous.id);
        }
        team.codes = records;
        team.onCodesChanged?.();
        if (event) team.audit(actor, event);
        return send(200, value);
    } finally { team.writingCodes = false; }
}

export async function syncCloud(team) {
    if(!team.cloud || !team.codes.some(r=>r.cloud && !r.deleted))return;
    if(team.syncingCloud)return team.syncingCloud;
    team.syncingCloud=(async()=>{
        const original=team.codes;
        const {rows}=await team.cloud({action:"list"});
        if(team.codes!==original || team.writingCodes || team.cloudChanging)return;
        const remote=new Map(rows.map(row=>[row.id,row]));
        const records=original.map(c=>c.cloud && !c.deleted && remote.has(c.id)?mergeLicense(c,remote.get(c.id)):c);
        if(JSON.stringify(records)!==JSON.stringify(original))await save(team,records,"","",()=>{});
    })().finally(()=>{team.syncingCloud=undefined;});
    return team.syncingCloud;
}

async function cloudAction(team,item,action,label,expires,send) {
    if(!team.cloud)return send(503,{message:"请在已配置云端授权的管理主机上操作。"});
    if(team.cloudChanging||team.writingCodes)return send(409,{message:"正在更新授权，请稍后再试。"});
    const names={create:"生成云端授权",enable:"恢复云端授权",disable:"停用云端授权",delete:"删除云端授权",edit:"修改云端授权",unbind:"解绑云端设备"};
    if(!Object.hasOwn(names,action))return send(400);
    if(["create","edit"].includes(action) && (typeof label!=="string"||!label.trim()||(expires!=null&&(!Number.isSafeInteger(expires)||expires<=Date.now()))))
        return send(400,{message:"请填写成员名称并选择未来的到期时间。"});
    team.cloudChanging=true;
    try{
        const command={id:item.id,action,label,expires:expires??null};
        if(action==="create"){
            command.proof=digest("canvas75-cloud:"+item.code);
            command.officeKey=team.office.publicKey;
        }
        const {record}=await team.cloud(command);
        const updated=mergeLicense(item,record);
        const records=action==="create"?[updated,...team.codes]:team.codes.map(c=>c.id===item.id?updated:c);
        return await save(team,records,"管理员",names[action]+" · "+item.label,send);
    }catch{return send(503,{message:"暂时无法确认云端操作结果，请同步授权后再检查。"});}
    finally{team.cloudChanging=false;}
}

export async function manageCodes(team, { action, id, label, cloud, expires, expected }, send) {
    if(action==="sync"){
        try{await syncCloud(team);return send(200,{ok:true});}
        catch{return send(503,{message:"暂时无法连接云端授权服务。"});}
    }
    if(team.cloudChanging)return send(409);
    const rows = [...team.codes];
    if (action === "create" && typeof label === "string" && label.trim()) {
        const rec = createCode(label.trim());
        if(cloud===true)return cloudAction(team,{...rec,cloud:true,code:"C"+rec.code},action,label,expires,send);
        rows.unshift(rec);
        return await save(team, rows, "管理员", "生成画布激活码 · " + rec.label, send);
    }
    const i = rows.findIndex(r => r.id === id);
    if (i < 0) return send(404);
    const item = { ...rows[i] };
    if(item.deleted)return send(404);
    if(action==="delete" && expected && (expected.label!==item.label ||
        expected.device!==(item.device?.slice(0,8) || "") || expected.redeemed!==(item.redeemed ?? null)))
        return send(409,{message:"成员信息或绑定设备已变化，请刷新后重新确认。"});
    if (action === "copy" && item.active) {
        team.audit("管理员", "获取画布激活码 · " + item.label);
        return send(200, { value: (team.address ? team.address + "/" : "") + item.code });
    }
    if(item.cloud)return cloudAction(team,item,action,label,expires,send);
    if (action === "unbind" || action === "delete") {
        if (item.device) item.previousDevices = [...new Set([...(item.previousDevices || []), item.device])];
        if (action === "delete") {
            // Keep the owner IDs for historical snapshots and usage, never the redeemable code.
            rows[i] = { id:item.id, label:item.label, issued:item.issued, active:false,
                code:"deleted", deleted:true, previousDevices:item.previousDevices || [] };
            return await save(team, rows, "管理员", "删除局域网成员 · " + item.label, send);
        }
        delete item.device;
        delete item.redeemed;
        delete item.version;
    } else if (action === "disable" || action === "enable") {
        item.active = action === "enable";
    } else return send(400);
    rows[i] = item;
    const name = { unbind: "解绑画布", disable: "停用激活码", enable: "启用激活码" }[action];
    return await save(team, rows, "管理员", name + " · " + item.label, send);
}

// The development host sends one-way proofs, never the raw code or machine identifiers.
export async function verifyCanvas(team, input, send) {
    const { action, proof, device, id, version } = input;
    if (typeof device !== "string" || !hashPattern.test(device)) return send(400);
    if (action === "check") {
        if (input.cloud && team.codes.some(r=>r.cloud && r.id===id && r.device!==device))
            await syncCloud(team).catch(()=>{});
        const record = team.codes.find(r => r.id === id && !r.deleted);
        if (!record || !record.active || record.device !== device || !!record.cloud!==!!input.cloud || (record.expires && record.expires<=Date.now())) return send(403);
        const result = { valid: true, ...team.office?.grant(record,input) };
        if (!team.cloudChanging && !team.writingCodes && typeof version === "string" && /^[a-z0-9.+-]+$/i.test(version) && record.version !== version) {
            const records = team.codes.map(r => r === record ? { ...r, version } : r);
            return save(team, records, "", "", send, result);
        }
        return send(200, result);
    }
    if (action !== "claim" || !hashPattern.test(proof)) return send(400);
    const rows = [...team.codes];
    if(team.cloudChanging)return send(409);
    const i = rows.findIndex(r => !r.cloud && !r.deleted && digest("canvas75-redeem:" + r.code) === proof);
    if (i < 0) return send(401);
    const rec = rows[i];
    if (!rec.active) return send(403);
    if (rec.device && rec.device !== device) return send(409);
    if (rec.device === device) return send(200, { id: rec.id });
    rows[i] = { ...rec, device, redeemed: Date.now() };
    return await save(team, rows, "开发版", "兑换画布授权 · " + rec.label, send, { id: rec.id });
}
