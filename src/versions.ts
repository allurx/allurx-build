/*
 * Copyright 2026 allurx
 * SPDX-License-Identifier: Apache-2.0
 */

import { upstream } from "./upstream.ts";
import { posix, resolve } from "node:path";
import { parseArgs } from "node:util";
import { local, discover, tags, type Snapshot } from "./version-sources.ts";

interface Manifest {
    devDependencies?: Record<string, string>;
    dependencies?: Record<string, string>;
    engines?: { node?: string };
    version?: string;
    packages?: Record<string, Manifest>;
}
interface Finding {
    path: string;
    component: string;
    actual: string | null;
    target: string | null;
    state: "match" | "drift" | "exception" | "unknown";
}
const exact = /^\d+\.\d+\.\d+$/;
function version(value: unknown) {
    return typeof value === "string" && /^(?:[~^]|>=?)?\d+(?:\.\d+){0,2}(?: <\d+)?$/.test(value) ? value : null;
}
function parse(text: string) {
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid object");
    return data as Manifest;
}

/**
 * 工具链跟随本工作区；独立发布的组件只采用正式版本标签及其解引用后的提交。
 */
export function targets(root: Snapshot, refs: Awaited<ReturnType<typeof tags>>) {
    const node = root.files.get(".node-version")?.trim() ?? "";
    const types = parse(root.files.get("package.json") ?? "{}").devDependencies?.["@types/node"] ?? "";
    if (typeof types !== "string" || !exact.test(node) || !exact.test(types)) throw new Error("invalid baseline");
    function latest(prefix: string) {
        return refs
            .filter((r) => r.name.startsWith(prefix) && exact.test(r.name.slice(prefix.length)))
            .sort((a, b) => b.name.localeCompare(a.name, "en", { numeric: true }))
            .at(0);
    }
    const workflow = latest("workflows-v");
    const minimum = version(parse(root.files.get("js-config/package.json") ?? "{}").engines?.node);
    return {
        node,
        types,
        minimum,
        workflow: workflow?.commit.sha ?? null,
        preset: workflow?.name ?? null,
        config: latest("js-config-v")?.name.slice("js-config-v".length) ?? null,
        parent: latest("maven-parent-v")?.name.slice("maven-parent-v".length) ?? null,
    };
}

type Baseline = ReturnType<typeof targets>;
const config = "@allurx/js-config";
const types = "@types/node";
function dependency(pkg: Manifest, key: string) {
    return pkg.devDependencies?.[key] ?? pkg.dependencies?.[key];
}
function nearest(files: Map<string, string>, dir: string, file: string) {
    for (;;) {
        const path = posix.join(dir, file);
        if (files.has(path)) return path;
        if (dir === ".") return;
        dir = posix.dirname(dir);
    }
}

/**
 * 只输出白名单版本值；不转发配置原文、URL、报错正文或任意脚本。
 */
export function inspect(snapshot: Snapshot, base: Baseline, shared = false) {
    const { files, source } = snapshot;
    const gaps = [...snapshot.gaps];
    const rows: Finding[] = [];
    const signals = new Set<string>();
    function check(path: string, component: string, actual: string | null, target: string | null, exception = false) {
        const state = exception ? "exception" : !actual || !target ? "unknown" : actual === target ? "match" : "drift";
        rows.push({ path, component, actual, target, state });
    }
    for (const [path, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
        try {
            if (path.endsWith(".node-version")) {
                check(path, "node", version(text.trim()), base.node);
            } else if (path.endsWith("package-lock.json")) {
                if (!parse(text).packages) gaps.push(path + ": unsupported lockfile");
            } else if (path.endsWith("package.json")) {
                const pkg = parse(text);
                const dir = posix.dirname(path);
                const runtimeFile = nearest(files, dir, ".node-version");
                const candidate = nearest(files, dir, "package-lock.json");
                const key = candidate ? posix.relative(posix.dirname(candidate), dir) : "";
                let packages: Manifest["packages"];
                if (candidate) {
                    try {
                        packages = parse(files.get(candidate) ?? "{}").packages;
                    } catch {
                        gaps.push(path + ": unreadable lockfile");
                    }
                }
                const entry = packages?.[key];
                const lock = key && !entry ? undefined : candidate;
                const runtime = runtimeFile && (posix.dirname(runtimeFile) === dir || entry) ? runtimeFile : undefined;
                const engine = pkg.engines?.node;
                if (!runtime && (engine || dependency(pkg, types) || dependency(pkg, config)))
                    check(path, "node", null, base.node);
                if (runtime && posix.dirname(runtime) !== dir)
                    check(path, "inherited node", version(files.get(runtime)?.trim()), base.node);
                if (engine !== undefined) {
                    const contract = engine === base.minimum && !!base.minimum;
                    const target = contract
                        ? base.minimum
                        : typeof engine === "string" && engine.includes(" <")
                          ? ">=" + base.node + " <" + String(Number(base.node.split(".")[0]) + 1)
                          : base.node;
                    check(path, "engines.node", version(engine), target, contract);
                } else if (runtime === posix.join(dir, ".node-version")) check(path, "engines.node", null, base.node);

                if (engine && lock) check(lock, path + " engines.node", version(entry?.engines?.node), version(engine));
                for (const [name, target] of [
                    [types, base.types],
                    [config, base.config],
                ] as const) {
                    const value = dependency(pkg, name);
                    if (value === undefined) continue;
                    if (name === config) signals.add(config);
                    if (shared && name === config && value === "file:./js-config") {
                        check(path, name, "file:./js-config", target, true);
                        continue;
                    }
                    check(path, name, version(value), target);
                    if (!lock) {
                        if (!path.startsWith("templates/") || !shared) check(path, "lock " + name, null, target);
                        continue;
                    }
                    check(
                        lock,
                        path + " declares " + name,
                        entry ? version(dependency(entry, name)) : null,
                        version(value)
                    );
                    let moduleDir = key;
                    for (;;) {
                        const item = packages?.[posix.join(moduleDir, "node_modules", name)];
                        if (item || !moduleDir || moduleDir === ".") {
                            check(lock, path + " resolves " + name, version(item?.version), target);
                            break;
                        }
                        moduleDir = posix.dirname(moduleDir);
                    }
                }
            } else if (path.endsWith("pom.xml")) {
                const block =
                    /<parent\s*>([\s\S]*?)<\/parent>/.exec(text.replaceAll(/<!--[\s\S]*?-->/g, ""))?.[1] ?? "";
                if (
                    /<groupId>\s*io\.allurx\s*<\/groupId>/.test(block) &&
                    /<artifactId>\s*maven-parent\s*<\/artifactId>/.test(block)
                ) {
                    signals.add("maven-parent");
                    check(path, "maven-parent", version(/<version>\s*([^<\s]+)/.exec(block)?.[1]), base.parent);
                }
            } else if (/\.ya?ml$/.test(path)) {
                for (const match of text.matchAll(
                    /^\s*(?:-\s*)?uses:\s*["']?allurx\/allurx-build\/([^\s@'"]+)@([^\s'"#]+)/gm
                )) {
                    signals.add("uses");
                    const pin = match[2] ?? "";
                    check(
                        path,
                        match[1]?.startsWith("actions/") ? "action" : "workflow",
                        /^[a-f0-9]{40}$/.test(pin) ? pin : "unpinned",
                        base.workflow
                    );
                }
            } else {
                if (path.endsWith(".jsonc")) gaps.push(path + ": review JSONC");
                const settings = parse(text) as { extends?: string[] };
                for (const value of settings.extends ?? []) {
                    const ref = /^(local|github)>allurx\/allurx-build(?:#(.*))?$/.exec(value);
                    if (!ref) continue;
                    signals.add("preset");
                    const tag = ref[2] ?? "";
                    check(
                        path,
                        "preset",
                        /^workflows-v\d+\.\d+\.\d+$/.test(tag) ? tag : "unpinned",
                        base.preset,
                        shared && ref[1] === "local"
                    );
                }
            }
        } catch {
            gaps.push(path + ": invalid configuration");
        }
    }
    return {
        source,
        kind: shared ? "shared" : signals.size ? "consumer" : gaps.length ? "unknown" : "unconnected",
        signals: [...signals],
        rows,
        gaps,
    };
}

async function main() {
    const { values } = parseArgs({
        options: {
            owner: { type: "string" },
            only: { type: "string", multiple: true },
            repo: { type: "string", multiple: true },
            branch: { type: "string", multiple: true },
            upstream: { type: "boolean" },
            "public-npm": { type: "string", multiple: true },
            json: { type: "boolean" },
        },
    });
    if (values.owner === "" || values.repo?.includes("") || (!values.owner && (values.only || values.branch)))
        throw new Error("owner required");
    const gaps: string[] = [];
    const root = await local(process.cwd());
    const base = targets(root, await tags(gaps));
    if (Object.values(base).includes(null)) gaps.push("incomplete release baseline");
    const snapshots = [root];
    const results = [inspect(root, base, true)];
    for (const dir of new Set((values.repo ?? []).map((p) => resolve(p)))) {
        if (dir !== process.cwd()) {
            const item = await local(dir);
            snapshots.push(item);
            results.push(
                inspect(
                    item,
                    base,
                    item.files.has("js-config/package.json") &&
                        item.files.has("maven-parent/pom.xml") &&
                        item.files.get("package.json")?.includes('"allurx-build"')
                )
            );
        }
    }
    if (values.owner) {
        for (const item of await discover(values.owner, gaps, values.branch, values.only)) {
            snapshots.push(item);
            results.push(inspect(item, base, item.source.startsWith("allurx/allurx-build@")));
        }
    }
    const coverage = values.owner
        ? process.env["GH_TOKEN"]
            ? "authorized subset"
            : "public only; private coverage unknown"
        : "local only";
    const releases = values.upstream ? await upstream(snapshots, values["public-npm"]) : undefined;
    if (releases?.some((r) => !r.target || !r.actual)) gaps.push("incomplete upstream coverage");
    if (values.json) console.log(JSON.stringify({ coverage, base, gaps, results, releases }, null, 2));
    else {
        console.log(coverage, base);
        for (const row of releases ?? []) console.log(JSON.stringify(row));
        for (const gap of gaps) console.log("! " + gap);
        for (const result of results) {
            console.log(result.source, result.kind, result.signals.join(", "));
            for (const row of result.rows)
                console.log(" ", row.state, row.path, row.component, row.actual ?? "?", "->", row.target ?? "?");
            for (const gap of result.gaps) console.log(" ! " + gap);
        }
    }
    if (gaps.length || results.some((r) => r.gaps.length || r.rows.some((row) => row.state === "unknown")))
        process.exitCode = 2;
    else if (
        releases?.some((r) => r.reason !== "match") ||
        results.some((r) => r.kind !== "unconnected" && r.rows.some((row) => row.state === "drift"))
    )
        process.exitCode = 1;
}

if (import.meta.main)
    await main().catch(() => {
        console.error("Check arguments, owner and local baseline.");
        process.exitCode = 2;
    });
