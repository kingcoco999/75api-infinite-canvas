import fs from "node:fs";
import { join } from "node:path";

// Only the native Electron files are shared. No editor JS, storage or credentials
// are loaded by the admin app. Removable media without hard links can use copies.
export function packageAdmin(kit) {
    const desktop = join(kit, "Canvas75");
    const folder = join(kit, "Admin");
    const app = join(folder, "resources/app");
    const source = join(desktop, "resources/app");
    const { version } = JSON.parse(fs.readFileSync(join(source, "package.json"), "utf8"));
    fs.mkdirSync(folder);
    fs.mkdirSync(app, { recursive: true });
    fs.mkdirSync(join(folder, "locales"));
    function share(name, alias = name) {
        const from = join(desktop, name);
        const to = join(folder, alias);
        if (!fs.lstatSync(from).isFile()) throw Error("Unexpected runtime entry: " + name);
        try { fs.linkSync(from, to); }
        catch { fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); }
    }
    const runtime = fs.readFileSync(join(desktop, "program-files.txt"), "utf8").split(/\r?\n/);
    for (const item of runtime) {
        const name = item.replaceAll("\\", "/");
        if (name === "Canvas75.exe") share(name, "index.exe");
        else if (/^(?:[\w.-]+\.(?:dll|pak|dat|bin)|locales\/[\w-]+\.pak|vk_swiftshader_icd\.json|LICENSE|LICENSES\.chromium\.html|version)$/.test(name))
            share(name);
    }
    share("resources/app/canvas.ico");
    fs.copyFileSync(join(import.meta.dirname, "admin-window.mjs"), join(app, "main.mjs"));
    fs.copyFileSync(join(import.meta.dirname, "admin-preload.cjs"), join(app, "admin-preload.cjs"));
    fs.writeFileSync(join(app, "package.json"), JSON.stringify({
        name: "canvas75-team", productName: "Canvas 75 管理后台", version, type: "module", main: "main.mjs",
    }));
    return join(folder, "index.exe");
}
