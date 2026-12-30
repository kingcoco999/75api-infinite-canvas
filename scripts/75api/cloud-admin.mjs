import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { unsealWindows } from "./protect.mjs";

export async function openCloud(fetcher) {
    const config = JSON.parse(await readFile(new URL("./cloud-config.json", import.meta.url), "utf8"));
    if (!/^https:\/\/canvas75-license-[a-f0-9]+\.[a-z0-9-]+\.workers\.dev$/.test(config.origin)) return;
    let secret;
    try {
        const sealed = await readFile(join(process.env.LOCALAPPDATA, "Canvas75-Cloud", "admin.dpapi"), "utf8");
        secret = await unsealWindows(sealed);
    } catch { return; }
    const send=process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE
        ? (await import("electron")).net.fetch.bind((await import("electron")).net) : fetcher;
    return async input => {
        const reply = await send(config.origin + "/v1/admin", {
            method: "POST", redirect: "error", credentials:"omit", signal: AbortSignal.timeout(5000),
            headers: { "content-type": "application/json", authorization: "Bearer " + secret },
            body: JSON.stringify(input),
        });
        if (!reply.ok) throw Error("CLOUD_ADMIN_UNAVAILABLE");
        return reply.json();
    };
}

export function mergeLicense(item,row) {
    if (row.id !== item.id) throw Error("CLOUD_LICENSE_ID");
    const previous = new Set(item.previousDevices);
    if (item.device && item.device !== row.device) previous.add(item.device);
    if (row.deleted) return { id:item.id, label:item.label, issued:item.issued, active:false, code:"deleted", cloud:true, deleted:true, previousDevices:[...previous] };
    return { ...item, label:row.label, issued:row.issued, active:!!row.active, expires:row.expires,
        device:row.device??undefined, version:row.version??undefined, redeemed:row.redeemed??undefined,
        seen:row.seen, epoch:row.epoch, previousDevices:[...previous] };
}
