// Package the office host and an employee installer into a new local folder.
// The office host uses the same Electron runtime. No personal settings or keys are bundled.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { prepareProtection, signWindows } from "../../../scripts/75api/protect.mjs";
import { dist, root, version } from "./bundle.mjs";
import { packageAdmin } from "./package-admin.mjs";

const keys = process.env.CANVAS75_SIGN_DIR ? resolve(process.env.CANVAS75_SIGN_DIR) : resolve(dist, "../.canvas75-release");
const certPath = join(process.env.CANVAS75_WINDOWS_SIGN_DIR ? resolve(process.env.CANVAS75_WINDOWS_SIGN_DIR) : keys, "publisher.dpapi");
if (!process.env.CANVAS75_SIGN_CERT && !fs.existsSync(certPath)) throw Error("Missing original Windows signing certificate");
const publisher = fs.readFileSync(join(keys, "public.pem"));
const release = join(dist, "release");
const { payload, signature } = JSON.parse(fs.readFileSync(join(release, "release.json"), "utf8"));
if (!verify(null, Buffer.from(payload), publisher, Buffer.from(signature, "base64"))) throw Error("Invalid release signature");
const info = JSON.parse(payload);
if (info.version !== "v" + version || !/^v\d+\.\d+\.\d+$/.test(info.version)) throw Error("Build the current desktop release first");
const directory = fs.mkdtempSync(join(dist, "kit-"));
const kit = join(directory, "Canvas75-Desktop-" + info.version);
fs.mkdirSync(kit);
const copy = (from, to) => {
    const target = join(kit, to);
    fs.mkdirSync(dirname(target), { recursive: true });
    fs.copyFileSync(from, target, fs.constants.COPYFILE_EXCL);
    return target;
};
const sha = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const installer = copy(join(release, "Canvas75Setup.exe"), "Canvas75Setup.exe");
if (sha(installer) !== info.digest) throw Error("Invalid installer digest");
copy(join(release, "release.json"), "release.json");
execFileSync(installer, ["--extract", join(kit, "Canvas75")], { windowsHide: true });
if (!publisher.equals(fs.readFileSync(join(kit, "Canvas75/resources/app/publisher.pem")))) throw Error("Inconsistent update publisher");
const helper = copy(prepareProtection(), "apps/desktop/dist/bin/Protection.exe");
const certificate = copy(join(kit, "Canvas75/publisher.cer"), "publisher.cer");
if (!(await signWindows(helper, certPath)).equals(fs.readFileSync(certificate))) throw Error("Inconsistent Windows certificate");
for (const name of [
    "team.mjs", "team-admin.mjs", "personal-editor.mjs", "admin-account.mjs", "canvas-codes.mjs", "desktop-releases.mjs",
    "cloud-config.json", "cloud-admin.mjs",
    "snapshot-history.mjs", "office.mjs", "office-assets.mjs", "office-prices.mjs", "office-proxy.mjs",
    "office-channels.mjs", "office-meter.mjs",
    "office-ledger.mjs", "protect.mjs", "video-response.mjs", "admin/index.html", "admin/admin.css",
    "admin/office.css", "admin/admin.js", "admin/office-ui.js", "admin/viewer.js",
]) {
    const relative = join("scripts/75api", name);
    copy(join(root, relative), relative);
}
for (const name of ["VERSION", "LICENSE"]) copy(join(root, name), name);
copy(join(root, "apps/desktop/canvas75/使用说明.txt"), "使用说明.txt");
copy(join(root, "apps/desktop/canvas75/publish-github.mjs"), "publish-github.mjs");
fs.writeFileSync(join(kit, "发布到GitHub.cmd"), [
    "@echo off", "setlocal", "chcp 65001 >nul", "title Canvas 75 - GitHub " + info.version,
    'cd /d "%~dp0"', 'set "ELECTRON_RUN_AS_NODE=1"', 'set "OPENAI_API_KEY="', 'set "CANVAS75_DEV_API_KEY="',
    '"%~dp0Canvas75\\Canvas75.exe" "%~dp0publish-github.mjs"', "pause", "",
].join("\r\n"), "ascii");
packageAdmin(kit);
fs.writeFileSync(join(kit,"启动管理后台.cmd"), [
    "@echo off", "setlocal", "chcp 65001 >nul", "title Canvas75 - Team Admin " + info.version,
    'cd /d "%~dp0"', 'set "ELECTRON_RUN_AS_NODE=1"', 'set "OPENAI_API_KEY="', 'set "CANVAS75_DEV_API_KEY="',
    '"%~dp0Canvas75\\Canvas75.exe" "%~dp0scripts\\75api\\team.mjs"', "if errorlevel 1 pause", "",
].join("\r\n"), "ascii");
fs.writeFileSync(join(kit, "SHA256.txt"), [
    "Canvas75Setup.exe", "release.json", "发布到GitHub.cmd", "publish-github.mjs", "publisher.cer", "Canvas75/Canvas75.exe", "Canvas75/Canvas75Manager.exe",
    "apps/desktop/dist/bin/Protection.exe", "启动管理后台.cmd", "Admin/index.exe",
    "Admin/resources/app/main.mjs", "Admin/resources/app/admin-preload.cjs", "Admin/resources/app/package.json",
    "scripts/75api/team.mjs", "scripts/75api/team-admin.mjs", "scripts/75api/admin/index.html",
    "scripts/75api/personal-editor.mjs", "scripts/75api/admin/viewer.js", "scripts/75api/admin/admin.css", "scripts/75api/office.mjs",
    "scripts/75api/office-channels.mjs", "scripts/75api/office-meter.mjs", "scripts/75api/office-proxy.mjs", "scripts/75api/office-ledger.mjs",
    "scripts/75api/video-response.mjs", "scripts/75api/admin/admin.js", "scripts/75api/admin/office-ui.js", "scripts/75api/admin/office.css",
].map(name=>sha(join(kit,name))+"  "+name).join("\r\n") + "\r\n");
console.log("Local office kit ready", kit);
