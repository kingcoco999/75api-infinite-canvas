import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export const root = path.resolve(here, "../../..");
export const dist = path.resolve(here, "../dist");
export const cli = path.join(root, "apps/cli");
export const version = fs.readFileSync(path.join(root, "VERSION"), "utf8").trim().replace(/^v/, "");
const req = createRequire(path.join(cli, "package.json"));
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const pkg = read(path.join(cli, "package.json"));

// Materialize the installed production graph. No pnpm links, developer profile or local settings in the installer.
function dependencies(target) {
    const installed = new Map();
    function install(parent, name, dest, optional = false) {
        let dir = parent;
        while (!fs.existsSync(path.join(dir, "node_modules", name, "package.json"))) {
            if (dir === path.dirname(dir)) {
                if (optional) return;
                throw Error("Missing dependency: " + name);
            }
            dir = path.dirname(dir);
        }
        const source = fs.realpathSync(path.join(dir, "node_modules", name));
        const top = path.join(target, "node_modules", name);
        let to = top;
        if (installed.has(top) && installed.get(top) !== source) to = path.join(dest, "node_modules", name);
        if (installed.get(to) === source) return;
        installed.set(to, source);
        fs.cpSync(source, to, { recursive: true, filter: file => path.basename(file) !== "node_modules" });
        const meta = read(path.join(source, "package.json"));
        for (const child of Object.keys(meta.dependencies || {})) install(source, child, to, !!meta.optionalDependencies?.[child]);
        for (const child of Object.keys(meta.optionalDependencies || {})) install(source, child, to, true);
    }
    for (const name of Object.keys(pkg.dependencies)) install(cli, name, target);
}

export async function bundle(output) {
    const target = path.join(output, "cli");
    const folder = path.join(target, "dist");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(target, "package.json"), JSON.stringify({ name: pkg.name, type: "module", version }));
    fs.copyFileSync(path.join(root, "packages/server/agent-instructions.md"), path.join(target, "agent-instructions.md"));
    fs.writeFileSync(path.join(folder, "VERSION"), "v" + version);
    fs.writeFileSync(path.join(folder, "activate.html"), fs.readFileSync(path.join(cli, "src/activate.html"), "utf8").replaceAll("开发版", "桌面版"));
    for(const name of ["offline.html","offline.js"]) fs.copyFileSync(path.join(cli,"src",name),path.join(folder,name));
    await req("esbuild").build({
        entryPoints: [path.join(cli, "src/desktop75.ts")], outfile: path.join(folder, "index.js"),
        bundle: true, platform: "node", target: "node22", format: "esm", external: Object.keys(pkg.dependencies),
    });
    dependencies(target);
    const ui = path.join(folder, "ui");
    execFileSync(process.execPath, [path.join(cli, "node_modules/vite/bin/vite.js"), "build", "--config", "ui/vite.config.ts", "--outDir", ui, "--logLevel", "warn"], {
        cwd: cli, stdio: "inherit", env: { ...process.env, VITE_CANVAS75_DESKTOP: "1", VITE_BASE: "/", NODE_ENV: "production" },
    });
    const html = path.join(ui, "index.html");
    fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace(/<title>.*?<\/title>/, "<title>Canvas 75 · 无限画布</title>"));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await bundle(path.join(dist, "stage"));
