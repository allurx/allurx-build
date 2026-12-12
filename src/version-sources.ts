/*
 * Copyright 2026 allurx
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFileSync } from "node:child_process";
import { lstat, opendir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface Snapshot {
    source: string;
    files: Map<string, string>;
    gaps: string[];
}

const skipped = /^(?:node_modules|\.git|dist|target|coverage|\.cache|\.local|\.wrangler)$/;
const wanted =
    /(?:^|\/)(?:package(?:-lock)?\.json|\.node-version|pom\.xml|\.?renovaterc(?:\.jsonc?)?|renovate\.jsonc?|action\.ya?ml|\.github\/workflows\/[^/]+\.ya?ml)$/;
const limit = 2 * 1024 * 1024;
const sha = /^[0-9a-f]{40}$/;
const safeName = /^[\w.-]{1,100}$/;
const validPath = (path: string) =>
    path.length <= 500 &&
    path.split("/").every((part) => part !== "." && part !== ".." && part !== "" && !/[\\\p{Cc}]/u.test(part));
const clean = (value: string) => value.replace(/\p{Cc}/gu, "?").slice(0, 500);

function snapshot(source: string): Snapshot {
    return { source: clean(source), files: new Map(), gaps: [] };
}

function problem(error: unknown) {
    return error instanceof ScanError ? error.message : "unreadable";
}
class ScanError extends Error {}

/**
 * 仅读取指定目录内的普通配置文件，遇到链接或无法访问的目录明确报告。
 */
export async function local(root: string): Promise<Snapshot> {
    const result = snapshot(root);
    if (!(await lstat(root).catch(() => null))?.isDirectory()) {
        result.gaps.push("invalid directory");
        return result;
    }

    // 由 Git 判断忽略规则，保留受跟踪的例外及新建、尚未暂存的工程。
    const ignored = new Set<string>();
    try {
        const git = await lstat(join(root, ".git")).catch((error: unknown) => {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        });
        if (git?.isDirectory() || git?.isFile()) {
            const paths = execFileSync(
                "git",
                [
                    "--no-optional-locks",
                    "-c",
                    "core.fsmonitor=false",
                    "-C",
                    root,
                    "ls-files",
                    "-z",
                    "--others",
                    "--ignored",
                    "--exclude-standard",
                    "--directory",
                ],
                { encoding: "utf8", stdio: "pipe", windowsHide: true }
            );
            for (const path of paths.split("\0")) ignored.add(path);
        }
    } catch {
        result.gaps.push("cannot determine Git exclusions");
        return result;
    }

    let visited = 0;
    async function walk(prefix: string): Promise<void> {
        if (prefix.split("/").length > 32) {
            result.gaps.push("depth limit: " + prefix);
            return;
        }
        try {
            for await (const entry of await opendir(join(root, prefix))) {
                if (++visited > 50000 || result.files.size >= 250) {
                    result.gaps.push("entry limit");
                    return;
                }
                if (skipped.test(entry.name)) continue;
                const path = prefix + entry.name;
                if (ignored.has(entry.isDirectory() ? path + "/" : path)) continue;
                if (!validPath(path) || entry.isSymbolicLink()) {
                    result.gaps.push("skipped: " + clean(path));
                    continue;
                }
                if (entry.isDirectory()) await walk(path + "/");
                else if (wanted.test(path)) {
                    try {
                        const file = join(root, path);
                        const info = await lstat(file);
                        if (!info.isFile() || info.size > limit) throw new ScanError("unsafe or oversized");
                        result.files.set(path, await readFile(file, "utf8"));
                    } catch (error) {
                        result.gaps.push(path + ": " + problem(error));
                    }
                }
            }
        } catch {
            result.gaps.push("unreadable: " + prefix);
        }
    }
    await walk("");
    return result;
}

interface Repository {
    name: string;
    owner: { login: string };
    default_branch: string;
    private: boolean;
}
interface Ref {
    name: string;
    commit: { sha: string };
}
interface Tree {
    truncated: boolean;
    tree: { path: string; type: string; mode: string; size?: number }[];
}

/**
 * 固定服务域名，禁止重定向。公开原文不携带令牌，异常不回显响应或请求头。
 */
async function request(path: string, raw = false, contents = false) {
    const headers: Record<string, string> = {
        Accept: contents ? "application/vnd.github.raw+json" : "application/vnd.github+json",
    };
    if (!raw && process.env["GH_TOKEN"]) headers["Authorization"] = "Bearer " + process.env["GH_TOKEN"];
    const response = await fetch((raw ? "https://raw.githubusercontent.com/" : "https://api.github.com/") + path, {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new ScanError("HTTP " + String(response.status));
    const max = raw || contents ? limit : 12 * limit;
    if (Number(response.headers.get("content-length")) > max) throw new ScanError("size limit");
    const data = await response.text();
    if (Buffer.byteLength(data) > max) throw new ScanError("size limit");
    return data;
}

async function pages<T>(path: string, gaps: string[], maxPages = 5) {
    const rows: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
        try {
            const batch = JSON.parse(await request(path + "?per_page=100&page=" + String(page))) as T[];
            if (!Array.isArray(batch)) throw new ScanError("invalid response");
            rows.push(...batch);
            if (batch.length < 100) return rows;
        } catch (error) {
            gaps.push(path + ": " + problem(error));
            return rows;
        }
    }
    gaps.push(path + ": page limit");
    return rows;
}

export async function tags(gaps: string[]) {
    return (await pages<Ref>("repos/allurx/allurx-build/tags", gaps)).filter((tag) => sha.test(tag.commit.sha));
}

async function remote(repo: string, ref: Ref, privateRepo: boolean) {
    const id = ref.commit.sha;
    const result = snapshot(repo + "@" + ref.name + "#" + id);
    try {
        if (!sha.test(id)) throw new ScanError("invalid revision");
        const data = JSON.parse(await request("repos/" + repo + "/git/trees/" + id + "?recursive=1")) as Tree;
        if (data.truncated) result.gaps.push("truncated tree");
        const paths: string[] = [];
        for (const file of data.tree) {
            const path = file.path;
            if (path.split("/").some((part) => skipped.test(part))) continue;
            if (file.mode === "120000" || file.type === "commit") {
                result.gaps.push("link: " + clean(path));
                continue;
            }
            if (file.type !== "blob" || !wanted.test(path)) continue;
            if (!validPath(path) || file.size === undefined || file.size > limit) {
                result.gaps.push("unsafe or oversized: " + clean(path));
                continue;
            }
            if (paths.length >= 250) {
                result.gaps.push("file limit");
                break;
            }
            paths.push(path);
        }
        for (let i = 0; i < paths.length; i += 5) {
            await Promise.all(
                paths.slice(i, i + 5).map(async (path) => {
                    const key = path.split("/").map(encodeURIComponent).join("/");
                    try {
                        const text = privateRepo
                            ? await request("repos/" + repo + "/contents/" + key + "?ref=" + id, false, true)
                            : await request(repo + "/" + id + "/" + key, true);
                        result.files.set(path, text);
                    } catch (error) {
                        result.gaps.push(path + ": " + problem(error));
                    }
                })
            );
        }
    } catch (error) {
        result.gaps.push(problem(error));
    }
    return result;
}

/**
 * 将公开清单与令牌可见的授权仓库合并。按分支在同一个提交上读取目录和文件。
 */
export async function discover(owner: string, gaps: string[], extra: string[] = [], only: string[] = []) {
    if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(owner)) throw new ScanError("invalid owner");
    const repos: Repository[] = [];
    if (only.length) {
        if (only.length > 100) gaps.push("repository limit");
        for (const name of new Set(only.slice(0, 100))) {
            if (!safeName.test(name) || name === "." || name === "..") {
                gaps.push("invalid repository");
                continue;
            }
            const path = "repos/" + owner + "/" + name;
            try {
                const repo = JSON.parse(await request(path)) as Repository;
                if (repo.name !== name || repo.owner.login.toLowerCase() !== owner.toLowerCase())
                    throw new ScanError("unexpected repository");
                repos.push(repo);
            } catch (error) {
                gaps.push(path + ": " + problem(error));
            }
        }
    } else {
        repos.push(...(await pages<Repository>("users/" + owner + "/repos", gaps)));
        if (process.env["GH_TOKEN"]) repos.push(...(await pages<Repository>("user/repos", gaps)));
    }
    const visible = new Map(
        repos.filter((r) => r.owner.login.toLowerCase() === owner.toLowerCase()).map((r) => [r.name, r])
    );
    if (visible.size > 100) gaps.push("repository limit");
    if (!visible.size) gaps.push("no visible repositories");
    const results: Snapshot[] = [];
    for (const r of [...visible.values()].slice(0, 100)) {
        if (!safeName.test(r.name) || r.name === "." || r.name === "..") {
            gaps.push("invalid repository");
            continue;
        }
        const repo = owner + "/" + r.name;
        const branches = await pages<Ref>("repos/" + repo + "/branches", gaps);
        const names = new Set([
            r.default_branch,
            ...branches.filter((b) => /^(?:dev|develop|development|main|master)$/.test(b.name)).map((b) => b.name),
            ...extra,
        ]);
        const cache = new Map<string, Snapshot>();
        let count = 0;
        for (const name of names) {
            if (++count > 10) {
                gaps.push(repo + ": branch limit");
                break;
            }
            const ref = branches.find((b) => b.name === name);
            if (!ref) {
                gaps.push(repo + ": missing branch " + clean(name));
                continue;
            }
            const previous = cache.get(ref.commit.sha);
            const item = previous
                ? { ...previous, source: clean(repo + "@" + name + "#" + ref.commit.sha) }
                : await remote(repo, ref, r.private);
            cache.set(ref.commit.sha, item);
            results.push(item);
            if (name === r.default_branch) {
                const config = item.files.get(".github/renovate.json") ?? item.files.get("renovate.json");
                if (config) {
                    try {
                        const base = (JSON.parse(config) as { baseBranchPatterns?: string[] }).baseBranchPatterns;
                        for (const branch of base ?? []) {
                            if (typeof branch === "string" && /^[\w./-]+$/.test(branch) && !branch.startsWith("/"))
                                names.add(branch);
                            else gaps.push(repo + ": review branch pattern");
                        }
                    } catch {
                        gaps.push(repo + ": unreadable branch config");
                    }
                }
            }
        }
    }
    return results;
}
