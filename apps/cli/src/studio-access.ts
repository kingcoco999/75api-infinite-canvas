import { createHash, randomBytes, verify } from "node:crypto";
import { join } from "node:path";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { CloudLicense } from "./cloud-license.js";

type Signed = { payload: string; publicKey: string; signature: string };
type Access = { mode:"locked" | "readonly" | "offline" | "online"; address?:string; id?:string; credential?:string; certificate?:string; reason?:string; cloud?:boolean; label?:string };
const hash = (text:string) => createHash("sha256").update(text).digest("hex");
const locked = (reason = "请先激活这台电脑。"):Access => ({ mode:"locked", reason });
const read = async (file:string) => {
    try { return await readFile(file, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
};
function unwrap(grant:Signed, id:string, device:string, fingerprint:string, key?:string, nonce?:string) {
    try {
        if ((key && grant.publicKey !== key) || !verify(null, Buffer.from(grant.payload), grant.publicKey, Buffer.from(grant.signature,"base64"))) return;
        const data = JSON.parse(grant.payload);
        if (data.id !== id || data.device !== device || data.fingerprint !== fingerprint || (nonce && data.nonce !== nonce)) return;
        if (typeof data.certificate === "string" && data.certificate) return data.certificate as string;
    } catch { return; }
}

// The office credential never crosses the legacy HTTP endpoint. Only its digest and a
// fresh nonce are included in the signed device receipt. The TLS pin lives in that receipt.
export class StudioAccess {
    state:Access = locked();
    private busy?:Promise<Access>;
    private checkingForSubmit=false;
    readonly cloud:CloudLicense;
    private pinFile:string;
    private proofFile:string;
    constructor(private home:string, private version:string, private changed:(state:Access)=>void) {
        this.cloud=new CloudLicense(home,version);
        this.pinFile = join(home,"office-receipt.json");
        this.proofFile = join(home,"office-credential");
    }
    private set(value:Access) {
        if (this.state.mode !== value.mode) this.changed(value);
        this.state = value;
        return value;
    }
    async revoke() {
        this.set(locked("设备已解绑或停用，请联系管理员。"));
        await rm(this.pinFile,{force:true});
    }
    async check(submit=false):Promise<Access> {
        if (this.busy && submit && !this.checkingForSubmit) {
            await this.busy;
            return this.check(true);
        }
        if (!this.busy) {
            this.checkingForSubmit=submit;
            this.busy = this.checkNow(submit).then(value=>this.set(value),()=>this.set(locked("无法验证设备，请检查本机授权目录。"))).finally(()=>{ this.busy=undefined; });
        }
        return this.busy;
    }
    private async checkNow(submit:boolean):Promise<Access> {
        const record = await read(join(this.home,"canvas-activation.json"));
        const installation = await read(join(this.home,"activation-device"));
        if (!record || !installation) return locked();
        const saved=JSON.parse(record);
        const { id, address } = saved;
        if (typeof address !== "string" || !/^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)
            || address.split(".").length !== 4 || !address.split(".").every(v=>/^(?:0|[1-9]\d{0,2})$/.test(v) && Number(v)<=255)
            || typeof id!=="string" || !/^[0-9a-f]{32}$/.test(id)) return locked("授权信息无效，请重新激活。");
        const status=saved.cloud===true ? await this.cloud.validate(saved,installation,submit) : undefined;
        if(status?.state==="locked")return locked("云端授权已停用、删除或解绑，请联系管理员。");
        if(status?.state==="expired")return locked("云端授权已到期，请联系管理员续期。");
        if(status?.state==="readonly")return {mode:"readonly",cloud:true};
        const lease=status?.lease;
        let credential = await read(this.proofFile);
        if (!credential) {
            credential = randomBytes(32).toString("hex");
            await writeFile(this.proofFile,credential,{flag:"wx",mode:0o600});
        }
        if (!/^[\da-f]{64}$/.test(credential)) return locked("设备凭据无效。");
        const device = hash(installation);
        const fingerprint = hash("canvas75-office:"+credential);
        const nonce = randomBytes(32).toString("hex");
        const receipt = lease ? undefined : await read(this.pinFile);
        const old:Signed|undefined = receipt ? JSON.parse(receipt) : undefined;
        const valid = old && unwrap(old,id,device,fingerprint);
        // Only a signed receipt for this installation and credential permits independent use.
        const unavailable = ():Access => lease ? {mode:"offline",id,address,cloud:true,label:lease.label} :
            valid ? {mode:"offline", id, address} : locked("首次激活需要连接管理后台，请确认后台已经启动。");
        let response;
        try {
            response = await fetch("http://"+address+":17479/v1/activation",{
                method:"POST", redirect:"error",signal:AbortSignal.timeout(valid||lease ? 2500 : 10000),headers:{"content-type":"application/json"},
                body:JSON.stringify({ action:"check", id, device, version:this.version, nonce, fingerprint,cloud:!!lease }),
            });
        } catch { return unavailable(); }
        if (response.status === 403 || response.status === 401) {
            if(lease)return unavailable();
            await this.revoke();
            return this.state;
        }
        const data = await response.json().catch(()=>null);
        if (!response.ok || data?.valid !== true) return unavailable();
        if (lease) {
            // Only the management PC whose public key was signed in the cloud lease may receive the office credential.
            const certificate=unwrap(data.grant,id,device,fingerprint,lease.officeKey,nonce);
            if(!certificate)return unavailable();
            return {mode:"online",address,id,credential,certificate,cloud:true,label:lease.label};
        }
        if (data.conflict) {
            await this.revoke();
            return locked("此设备的凭据已变更。请联系管理员解绑后重新激活。");
        }
        if (!data.grant) {
            // Previous management versions can only grant online access to an unpaired desktop.
            if (old) return unavailable();
            return { mode:"online", address, id };
        }
        const grant = data.grant as Signed;
        const certificate = unwrap(grant,id,device,fingerprint,valid ? old?.publicKey : undefined,nonce);
        if (!certificate) return locked("管理台签名不一致，请确认主机并重新激活。");
        if (!valid || certificate !== valid) {
            await writeFile(this.pinFile+".part", JSON.stringify(grant), {mode:0o600});
            await rename(this.pinFile+".part", this.pinFile);
        }
        return { mode:"online",address,id,credential,certificate };
    }
}
