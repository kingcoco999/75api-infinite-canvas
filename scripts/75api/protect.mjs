
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const source = fileURLToPath(new URL("./Protection.cs", import.meta.url));
const tool = fileURLToPath(new URL("../../apps/desktop/dist/bin/Protection.exe", import.meta.url));
export function prepareProtection() {
    if (existsSync(tool) && (!existsSync(source) || statSync(source).mtimeMs <= statSync(tool).mtimeMs)) return tool;
    mkdirSync(dirname(tool), { recursive: true });
    execFileSync(join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
        ["/nologo", "/r:System.Security.dll", "/out:" + tool, source], { windowsHide: true });
    return tool;
}
function windows(action, args, input = "") {
    return new Promise((resolve, reject) => {
        const child = spawn(prepareProtection(), [action, ...args], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
        const chunks = [];
        child.stdout.on("data", data => chunks.push(data));
        child.once("error", reject);
        child.stdin.on("error", reject);
        child.stdin.end(input);
        child.once("close", code => {
            if (code === 0) resolve(Buffer.concat(chunks).toString("utf8").trim());
            else reject(Error("WINDOWS_PROTECTION_UNAVAILABLE"));
        });
    });
}
export function sealWindows(text) {
    return windows("seal", [], Buffer.from(text, "utf8").toString("base64"));
}
export async function unsealWindows(value) {
    return Buffer.from(await windows("open", [], value), "base64").toString("utf8");
}
export async function officeCertificate(keyFile) {
    const [certificate, archive] = (await windows("tls", [keyFile])).split(".");
    if (!certificate || !archive) throw Error("TLS_IDENTITY_MISSING");
    return { certificate, pfx: Buffer.from(archive, "base64") };
}
export async function signWindows(file, keyFile) {
    const identity = process.env.CANVAS75_SIGN_CERT || "";
    if (identity && !/^[\da-f]+$/i.test(identity)) throw Error("INVALID_SIGNER");
    if (!identity) await windows("sign", [keyFile]);
    const command = [
        "$ErrorActionPreference='Stop'",
        "Add-Type -AssemblyName System.Security",
        identity ? "$cert=Get-Item -LiteralPath ('Cert:\\CurrentUser\\My\\'+$env:CANVAS75_SIGN_CERT)" :
            "$cert=[Security.Cryptography.X509Certificates.X509Certificate2]::new([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($env:CANVAS_KEY_PATH),$null,'CurrentUser'),'','UserKeySet')",
        "if(!$cert.HasPrivateKey -or $cert.NotAfter -le (Get-Date)){throw 'Certificate is invalid'}",
        "$null=Set-AuthenticodeSignature -LiteralPath $env:CANVAS_SIGN_TARGET -Certificate $cert -HashAlgorithm SHA256",
        "$check=Get-AuthenticodeSignature -LiteralPath $env:CANVAS_SIGN_TARGET",
        "if(!$check.SignerCertificate -or $check.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or $check.Status -in @('NotSigned','HashMismatch','NotSupportedFileFormat','Incompatible')){throw 'Signature check failed'}",
        "[Console]::Out.Write([Convert]::ToBase64String($cert.RawData))",
    ].join("; ");
    const data = execFileSync(join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, encoding: "utf8",
            env: { ...process.env, CANVAS_KEY_PATH: keyFile, CANVAS_SIGN_TARGET: file } });
    return Buffer.from(data.trim(), "base64");
}
