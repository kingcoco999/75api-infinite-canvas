import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const derive = promisify(scrypt);

export async function loadAccount(file) {
    let text;
    try { text = await readFile(file, "utf8"); }
    catch (e) { if (e.code === "ENOENT") return null; throw e; }
    const record = JSON.parse(text);
    if (typeof record?.username !== "string" || !record.username.trim() ||
        !/^[a-f0-9]{32}$/.test(record.salt) || !/^[a-f0-9]{128}$/.test(record.digest)) {
        throw new Error("管理员账号文件异常，请从备份恢复。");
    }
    return record;
}

async function matches(record, password) {
    if (!record || typeof password !== "string") return false;
    const digest = await derive(password, Buffer.from(record.salt, "hex"), 64);
    return timingSafeEqual(digest, Buffer.from(record.digest, "hex"));
}

export async function authenticate(team, action, input, send) {
    const record = team.account;
    const username = typeof input?.username === "string" ? input.username.trim() : "";
    const password = input?.password;
    if (action === "setup" && record) return send(409, { error: "管理员已设置，请直接登录。" });
    if (action !== "setup" && !record) return send(409, { error: "请先创建管理员账号。" });
    if (!username || typeof password !== "string" || !password.trim()) return send(400, { error: "请输入管理员账号和密码。" });
    if (action === "login") {
        if (!await matches(record, password) || record.username !== username || record !== team.account) {
            return send(401, { error: "账号或密码错误，请重新输入。" });
        }
    } else {
        if (password !== input.confirm) return send(400, { error: "两次输入的密码不一致。" });
        if (team.writingAccount) return send(409, { error: "管理员设置正在保存，请刷新后重试。" });
        team.writingAccount = true;
        try {
            if (action === "account" && !await matches(record, input.current)) {
                return send(403, { error: "当前密码不正确。" });
            }
            const salt = randomBytes(16);
            const digest = await derive(password, salt, 64);
            const next = { username, salt: salt.toString("hex"), digest: digest.toString("hex") };
            if (action === "setup") {
                await writeFile(team.accountFile, JSON.stringify(next), { flag: "wx", mode: 0o600 });
            } else {
                await writeFile(team.accountFile + ".part", JSON.stringify(next), { mode: 0o600 });
                await rename(team.accountFile + ".part", team.accountFile);
            }
            team.account = next;
            team.sessions.clear();
        } finally { team.writingAccount = false; }
    }
    const session = randomBytes(32).toString("hex");
    team.sessions.add(session);
    team.audit("管理员", { setup: "创建管理员账号", login: "登录管理后台", account: "修改管理员账号与密码" }[action]);
    return send(200, { session });
}
