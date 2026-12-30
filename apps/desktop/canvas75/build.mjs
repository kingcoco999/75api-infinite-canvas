import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, createPublicKey, sign } from "node:crypto";
import { join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { signWindows } from "../../../scripts/75api/protect.mjs";
import { bundle, dist, root, version } from "./bundle.mjs";

const src = fileURLToPath(new URL(".", import.meta.url));
const csc = join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
const run = (exe, args, cwd = src) => execFileSync(exe, args, { cwd, stdio: "inherit", windowsHide: true });
const desktop = JSON.parse(fs.readFileSync(join(src, "../package.json")));
const ev = desktop.devDependencies.electron;
const filename = "electron-v" + ev + "-win32-x64.zip";
const downloads = join(dist, "downloads");
fs.mkdirSync(downloads, { recursive: true });
const archive = join(downloads, filename);
const sha = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const checksum = "7c342aee45d5b4ccafe5dfe9037028796b082735a576e21e2b4e2d8422ebb727";
if (ev !== "45.2.1") throw Error("Verify the new release and update the Electron digest first.");
if (!fs.existsSync(archive) || sha(archive) !== checksum) {
    const mirror = join(downloads, "runtime-mirror.zip");
    if (fs.existsSync(mirror) && sha(mirror) === checksum) fs.copyFileSync(mirror, archive);
    else run("curl.exe", ["-fLsS", "-o", archive, "https://github.com/electron/electron/releases/download/v" + ev + "/" + filename]);
}
if (sha(archive) !== checksum) throw Error("Electron checksum mismatch");
const keys = process.env.CANVAS75_SIGN_DIR ? resolve(process.env.CANVAS75_SIGN_DIR) : resolve(src, "../.canvas75-release");
fs.mkdirSync(keys, { recursive: true, mode: 0o700 });
const keyFile = join(keys, "private.pem");
if (!fs.existsSync(keyFile)) {
    if (fs.existsSync(join(keys, "public.pem"))) throw Error("Restore the original signing key first.");
    const { privateKey } = generateKeyPairSync("ed25519");
    fs.writeFileSync(keyFile, privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 });
}
const signer = fs.readFileSync(keyFile);
const publicKey = createPublicKey(signer).export({ format: "pem", type: "spki" });
if (!fs.existsSync(join(keys,"public.pem"))) fs.writeFileSync(join(keys,"public.pem"),publicKey,{flag:"wx"});
else if(fs.readFileSync(join(keys,"public.pem"),"utf8").trim()!==publicKey.trim())throw Error("Wrong publisher key");
const certDir = process.env.CANVAS75_WINDOWS_SIGN_DIR ? resolve(process.env.CANVAS75_WINDOWS_SIGN_DIR) : keys;
fs.mkdirSync(certDir, { recursive: true, mode: 0o700 });
const certPath = join(certDir, "publisher.dpapi");
const work = fs.mkdtempSync(join(dist, "win-"));
const out = join(work, "Canvas75");
fs.mkdirSync(out);
const app = join(out, "resources/app");
const exe = join(out, "Canvas75.exe");
const icon = join(app, "canvas.ico");
run("tar.exe", ["-xf", archive, "-C", out]);
fs.renameSync(join(out, "electron.exe"), exe);
fs.mkdirSync(app, { recursive: true });
fs.copyFileSync(join(root,"scripts/75api/cloud-config.json"),join(app,"cloud-config.json"));
fs.copyFileSync(join(root,"UPDATE_SOURCE.json"),join(app,"UPDATE_SOURCE.json"));
fs.writeFileSync(join(app, "package.json"), JSON.stringify({ name: "canvas75", productName: "Canvas 75", version, type: "module", main: "main.mjs" }));
fs.writeFileSync(join(app, "publisher.pem"), publicKey);
fs.writeFileSync(join(app,"welcome.html"), fs.readFileSync(join(src,"welcome.html"),"utf8").replace("__VERSION__",version));
for (const file of ["main.mjs", "channel.mjs", "office-client.mjs", "personal-usage.mjs", "updates.mjs", "storage-paths.mjs", "key.html", "key.js", "preload.cjs"]) {
    fs.copyFileSync(join(src, file), join(app, file));
}
for (const file of ["config.mjs", "gateway.mjs", "office-prices.mjs", "video-response.mjs", "video75.js"]) {
    fs.copyFileSync(join(root, "scripts/75api", file), join(app, file));
}
fs.copyFileSync(join(root, "LICENSE"), join(out, "LICENSE-Canvas.txt"));
const compiler = ["/nologo", "/codepage:65001", "/optimize+", "/r:System.Drawing.dll"];
run(csc, [...compiler, "/out:" + join(work, "art.exe"), "Artwork.cs", "CanvasMark.cs"]);
run(join(work, "art.exe"), [icon, exe]);
const certificate=await signWindows(exe,certPath);
fs.writeFileSync(join(out, "publisher.cer"),certificate);
const manager=join(out,"Canvas75Manager.exe");
run(csc,[...compiler,"/target:winexe","/platform:x64","/r:System.Windows.Forms.dll","/r:Microsoft.CSharp.dll",
    "/win32icon:"+icon,"/out:"+manager,"Maintenance.cs","WindowsInstall.cs"]);
if(!(await signWindows(manager,certPath)).equals(certificate))throw Error("Inconsistent maintenance certificate");
if (process.argv.includes("--stage")) fs.cpSync(join(dist, "stage/cli"), join(app, "cli"), { recursive: true });
else await bundle(app);
const inventory=fs.readdirSync(out,{recursive:true,withFileTypes:true})
    .filter(entry=>entry.isFile()).map(entry=>join(entry.parentPath,entry.name).slice(out.length+1));
fs.writeFileSync(join(out,"program-files.txt"),inventory.join("\r\n"));
console.log("Portable", basename(work));
if (process.argv.includes("--portable")) process.exit(0);
const payloadFile = join(work, "app.zip");
run("tar.exe", ["-a", "-cf", payloadFile, "-C", out, "."]);
const setup = join(work, "Canvas75Setup.exe");
const metadata = join(work, "InstallerVersion.cs");
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid installer version");
fs.writeFileSync(metadata, `[assembly: System.Reflection.AssemblyFileVersion("${version}.0")]\n[assembly: System.Reflection.AssemblyInformationalVersion("${version}")]\n`);
run(csc, [...compiler, "/target:winexe", "/platform:x64", "/r:System.Windows.Forms.dll", "/r:System.IO.Compression.dll",
    "/r:System.IO.Compression.FileSystem.dll", "/r:Microsoft.CSharp.dll", "/win32icon:" + icon, "/out:" + setup,
    "/resource:" + payloadFile + ",app.zip", metadata, "Setup.cs", "InstallerView.cs", "CanvasMark.cs", "WindowsInstall.cs"]);
if(!(await signWindows(setup,certPath)).equals(certificate))throw Error("Inconsistent signing certificate");
const payload = JSON.stringify({ version: "v" + version, digest: sha(setup), notes: fs.readFileSync(join(root, "CHANGELOG.md"), "utf8") });
fs.writeFileSync(join(work, "release.json"), JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), signer).toString("base64") }));
const release = join(dist, "release");
fs.mkdirSync(release, { recursive: true });
for (const file of ["Canvas75Setup.exe", "release.json"]) fs.copyFileSync(join(work, file), join(release, file));
console.log("Installer ready", release, "v" + version);
