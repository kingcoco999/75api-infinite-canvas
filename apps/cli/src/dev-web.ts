import type { Server } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebHost } from "@infinite-canvas/server";
import { canvasActivation } from "./canvas-activation.js";

export async function createDevWeb(http: Server): Promise<WebHost> {
    const { createServer } = await import("vite");
    const vite = await createServer({
        configFile: fileURLToPath(new URL("../ui/vite.config.ts", import.meta.url)),
        server: { middlewareMode: true, hmr: { server: http } },
        appType: "spa",
    });
    const activation = process.env.CANVAS75_ACTIVATION_DIR && process.env.VITE_CANVAS75_DEV === "1"
        ? canvasActivation(process.env.CANVAS75_ACTIVATION_DIR) : undefined;
    const serve: WebHost["middleware"] = (req, res, next) => {
        const match = /^\/__canvas75\/updates\/(VERSION|CHANGELOG\.md)$/.exec(req.path);
        if (!match || process.env.VITE_CANVAS75_DEV !== "1") return vite.middlewares(req, res, next);
        // Do not turn the signed-in user's GitHub CLI into a general-purpose proxy.
        if (req.method !== "GET" || req.headers["x-canvas75-check"] !== "1" ||
            (req.headers.origin && req.headers.origin !== "http://" + req.headers.host)) {
            res.sendStatus(403);
            return;
        }
        const gh = process.platform === "win32" ? [
            process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Microsoft/WinGet/Packages/GitHub.cli_Microsoft.Winget.Source_8wekyb3d8bbwe/bin/gh.exe"),
            process.env.ProgramFiles && join(process.env.ProgramFiles, "GitHub CLI/gh.exe"),
            process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs/GitHub CLI/gh.exe"),
        ].find(path => path && existsSync(path)) : "gh";
        if (!gh) { res.sendStatus(503); return; }
        const file = "repos/kingcoco999/75api-infinite-canvas/contents/" + match[1] + "?ref=main";
        execFile(gh, ["api", "--hostname", "github.com", "-H", "Accept: application/vnd.github.raw+json", file],
            { windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: "1" } }, (error, stdout) => {
                if (res.destroyed) return;
                if (error) res.sendStatus(502);
                else res.type("text/plain").send(stdout);
            });
    };
    return {
        middleware: activation ? (req, res, next) => activation(req, res, (error?: unknown) => {
            if (error) next(error);
            else serve(req, res, next);
        }) : serve,
        close: () => vite.close(),
    };
}
