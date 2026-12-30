// Runs from an assembled team kit. Never stage the workspace, credentials or admin files.
import { spawnSync } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";

const kit = import.meta.dirname;
const app = join(kit, "Canvas75/resources/app");
const read = file => readFileSync(file, "utf8");
const repo = JSON.parse(read(join(app, "UPDATE_SOURCE.json"))).repository;
const cli = [
    join(process.env.LOCALAPPDATA, "Microsoft/WinGet/Packages/GitHub.cli_Microsoft.Winget.Source_8wekyb3d8bbwe/bin/gh.exe"),
    join(process.env.ProgramFiles, "GitHub CLI/gh.exe"),
].find(existsSync) || "gh.exe";
function gh(...args) {
    const result = spawnSync(cli, args, { cwd: kit, encoding: "utf8", windowsHide: true, stdio: ["ignore","pipe","inherit"],
        env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" } });
    if (result.error) throw Error("找不到 GitHub CLI。请安装 gh 并使用发布账号登录。");
    if (result.status !== 0) throw Error("GitHub 操作未完成，请检查登录状态、网络和发布页的草稿。");
    return result.stdout.trim();
}

async function publish() {
    if (repo !== "kingcoco999/75api-infinite-canvas") throw Error("请核对更新仓库。");
    const manifest = join(kit, "release.json");
    const installer = join(kit, "Canvas75Setup.exe");
    const {payload, signature} = JSON.parse(read(manifest));
    if (!verify(null, Buffer.from(payload), read(join(app,"publisher.pem")), Buffer.from(signature, "base64")))
        throw Error("发布清单签名无效。");
    const {version, digest, notes} = JSON.parse(payload);
    if (!/^v\d+\.\d+\.\d+$/.test(version) || version !== read(join(kit,"VERSION")).trim() ||
        version !== "v" + JSON.parse(read(join(app, "package.json"))).version ||
        digest !== createHash("sha256").update(readFileSync(installer)).digest("hex")) throw Error("安装包与签名版本不一致。");
    console.log("即将公开发布 Canvas 75 " + version + " 到 https://github.com/" + repo);
    console.log("仅上传 Canvas75Setup.exe 和 release.json（含更新记录）。");
    if (!process.argv.includes("--publish")) {
        const prompt = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await prompt.question("确认发布？输入 Y 并回车，其他输入取消。 ");
        prompt.close();
        if (answer.trim().toLowerCase() !== "y") return console.log("已取消。");
    }
    const tags = gh("api","repos/"+repo+"/releases","--paginate","--jq",".[] | select(.prerelease == false) | .tag_name");
    if (tags.split(/\r?\n/).some(tag => /^v\d+\.\d+\.\d+$/.test(tag) && tag.localeCompare(version,"en",{numeric:true}) >= 0))
        throw Error("已有相同或更高版本，请检查 GitHub 发布页和草稿。未覆盖任何版本。");
    const details = notes.split(/^## /m).find(block => block.startsWith(version + " "))?.split("\n").slice(1).join("\n").trim();
    console.log("正在上传签名安装包，请勿关闭窗口…");
    const url = gh("release","create",version,"Canvas75Setup.exe","release.json","--repo",repo,"--latest",
        "--title","Canvas 75 "+version+" · Windows x64","--notes",
        (details || version) + "\n\n请下载 Canvas75Setup.exe。\n\nSHA-256  `" + digest + "`");
    console.log(url);
    const published = JSON.parse(gh("api","repos/"+repo+"/releases/latest"));
    const uploaded = file => {
        const asset = published.assets.find(item => item.name === basename(file));
        const expected = file === installer ? digest : createHash("sha256").update(readFileSync(file)).digest("hex");
        return asset?.state === "uploaded" && asset.size === statSync(file).size &&
            (!asset.digest || asset.digest === "sha256:" + expected);
    };
    if (published.tag_name !== version || !uploaded(manifest) || !uploaded(installer))
        throw Error("请在 GitHub 核对最新版本和两个附件。不要重复上传。");
    console.log("已发布 " + version + "，已接入 GitHub 更新的桌面版可以点击状态灯检查。");
}

publish().catch(error => { console.error(error.message); process.exitCode = 1; });
