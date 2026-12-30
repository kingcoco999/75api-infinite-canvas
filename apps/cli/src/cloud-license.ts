import { createHash, randomBytes, verify } from "node:crypto";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import config from "../../../scripts/75api/cloud-config.json" with { type:"json" };

type Receipt = {payload:string; signature:string};
type Lease = {valid:boolean; id:string; epoch:number; nonce:string; device:string; binding:string; issued:number;
    expires:number; end:number|null; officeKey:string; label:string};
export type CloudRecord = {cloud:true; id:string; epoch:number; address:string; receipt:Receipt};
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const credential=(installation:string)=>digest("canvas75-cloud-device:"+installation);
const binding=(installation:string)=>digest("canvas75:device:"+credential(installation));
function sendDesktop(action:string,nonce:string,body:string) {
    return new Promise<{status:number; receipt?:Receipt}>((resolve,reject)=>{
        function finish() {
            clearTimeout(timer);
            process.off("message",receive);
        }
        function receive(data:any) {
            if(data?.type!=="cloud-reply"||data.nonce!==nonce)return;
            finish();
            resolve(data);
        }
        const timer=setTimeout(()=>{finish();reject(Error("CLOUD_TIMEOUT"));},5000);
        process.on("message",receive);
        process.send?.({type:"cloud-auth",action,nonce,body},err=>{if(err){finish();reject(err);}});
    });
}
function unpack(receipt:Receipt, installation:string, nonce?:string):Lease | undefined {
    try {
        if(!verify(null,Buffer.from(receipt.payload),config.publicKey,Buffer.from(receipt.signature,"base64")))return;
        const lease:Lease=JSON.parse(receipt.payload);
        if(lease.device!==digest(installation)||lease.binding!==binding(installation)||(nonce && lease.nonce!==nonce))return;
        if(!/^[a-f0-9]{32}$/.test(lease.id)||!Number.isSafeInteger(lease.epoch)||!Number.isSafeInteger(lease.issued))return;
        if(lease.valid && (!Number.isSafeInteger(lease.expires)||lease.expires>lease.issued+72*3600000||!lease.officeKey))return;
        return lease;
    } catch { return; }
}
export class CloudLicense {
    private nextCheck=0;
    private lastId="";
    constructor(private home:string,private version:string){}
    private async save(record:CloudRecord) {
        const target=join(this.home,"canvas-activation.json");
        await writeFile(target+".part",JSON.stringify(record),{mode:0o600});
        await rename(target+".part",target);
        this.nextCheck=Date.now()+300000;
        this.lastId=record.id;
    }
    private async contact(installation:string,action:"claim"|"check",data:object) {
        const nonce=randomBytes(32).toString("hex");
        const response=await sendDesktop(action,nonce,JSON.stringify({...data,nonce,device:digest(installation),credential:credential(installation),version:this.version}));
        if(action==="claim"&&response.status===403)return;
        if(response.status!==200||!response.receipt)throw Error("CLOUD_UNAVAILABLE");
        const receipt=response.receipt;
        const lease=unpack(receipt,installation,nonce);
        if(!lease)throw Error("CLOUD_SIGNATURE");
        return {lease,receipt};
    }
    async claim(installation:string,address:string,code:string) {
        const result=await this.contact(installation,"claim",{proof:digest("canvas75-cloud:"+code)});
        if(!result?.lease.valid)return false;
        const {id,epoch}=result.lease;
        await this.save({cloud:true,id,epoch,address,receipt:result.receipt});
        return true;
    }
    async validate(record:CloudRecord,installation:string,force:boolean) {
        const {id,epoch}=record;
        let lease=unpack(record.receipt,installation);
        if(lease?.id!==id||lease.epoch!==epoch)lease=undefined;
        if(force||this.lastId!==id||Date.now()>=this.nextCheck||!lease){
            const result=await this.contact(installation,"check",{id,epoch}).catch(()=>undefined);
            if(result && result.lease.id===id && result.lease.epoch===epoch){
                lease=result.lease;
                await this.save({...record,receipt:result.receipt});
            }else{
                this.nextCheck=Date.now()+300000;
                this.lastId=id;
            }
        }
        if(!lease?.valid)return {state:"locked" as const};
        if(lease.end!==null&&Date.now()>=lease.end)return {state:"expired" as const};
        if(Date.now()>=lease.expires||Date.now()<lease.issued-300000)return {state:"readonly" as const};
        return {state:"valid" as const,lease};
    }
}
