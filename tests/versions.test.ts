/*
 * Copyright 2026 allurx
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm, symlink, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspect, targets } from "../src/versions.ts";
import { discover, local } from "../src/version-sources.ts";

function sample(files: Record<string, string>) {
    return { source: "fixture", files: new Map(Object.entries(files)), gaps: [] };
}
const pin = "a".repeat(40);
const base = targets(
    sample({
        ".node-version": "26.0.0",
        "package.json": JSON.stringify({ devDependencies: { "@types/node": "26.1.0" } }),
        "js-config/package.json": '{"engines":{"node":">=24"}}',
    }),
    ["workflows-v2.9.0", "workflows-v2.10.0", "workflows-v3.0.0-beta", "js-config-v1.2.0", "maven-parent-v1.0.0"].map(
        (name) => ({ name, commit: { sha: pin } })
    )
);

await test("compare the actual pin independently of comments and detect each integration alone", () => {
    assert.equal(base.preset, "workflows-v2.10.0");
    for (const [path, text] of Object.entries({
        ".github/workflows/site.yml":
            "uses: allurx/allurx-build/.github/workflows/site.yml@" + "b".repeat(40) + " # workflows-v2.10.0",
        "actions/example/action.yml": "  - uses: allurx/allurx-build/actions/example@main",
        ".github/renovate.json": '{"extends":["github>allurx/allurx-build#workflows-v2.0.0"]}',
        "module/pom.xml":
            "<parent><groupId>io.allurx</groupId><artifactId>maven-parent</artifactId><version>0.9.0</version></parent>",
        "packages/foo/package.json": '{"dependencies":{"@allurx/js-config":"1.0.0"}}',
    })) {
        const result = inspect(sample({ [path]: text }), base);
        assert.equal(result.kind, "consumer");
        assert.ok(result.rows.some((r) => r.state === "drift"));
    }
    assert.equal(
        inspect(
            sample({ ".node-version": "26.0.0", "action.yml": "# uses: allurx/allurx-build/actions/example@main" }),
            base
        ).kind,
        "unconnected"
    );
});

await test("report a stale Node floor even if the shared package still declares it", () => {
    const result = inspect(
        sample({
            ".node-version": "26.0.0",
            "package.json": '{"engines":{"node":">=24"}}',
        }),
        base
    );
    const node = result.rows.find((r) => r.component === "engines.node");
    assert.equal(node?.state, "drift");
    assert.equal(node.target, ">=26");
});

await test("separate nested workspace lock resolution, the current Node floor and new templates", () => {
    const pkg = { engines: { node: ">=26" }, devDependencies: { "@types/node": "26.1.0" } };
    const result = inspect(
        sample({
            ".node-version": "26.0.0",
            "package.json": '{"workspaces":["tools/*"],"engines":{"node":"26.0.0"}}',
            "tools/cli/package.json": JSON.stringify(pkg),
            "package-lock.json": JSON.stringify({
                packages: {
                    "": { engines: { node: "26.0.0" } },
                    "tools/cli": pkg,
                    "node_modules/@types/node": { version: "26.1.0" },
                    "tools/cli/node_modules/@types/node": { version: "24.1.0" },
                },
            }),
            "templates/new/.node-version": "24.0.0",
            "templates/new/package.json": JSON.stringify(pkg),
        }),
        base,
        true
    );
    assert.ok(result.rows.some((r) => r.component === "inherited node" && r.state === "match"));
    assert.ok(result.rows.some((r) => r.state === "match" && r.actual === ">=26"));
    assert.deepEqual(
        result.rows.filter((r) => r.state === "drift").map((r) => r.actual),
        ["24.0.0", "24.1.0"]
    );
    assert.ok(!result.rows.some((r) => r.state === "unknown"));
});

await test("skip ignored snapshots without hiding tracked files or new projects", async () => {
    const root = await mkdtemp(join(tmpdir(), "versions-git-"));
    try {
        execFileSync("git", ["init", "-q", root]);
        await writeFile(join(root, ".gitignore"), "/work/\n/fixtures/*\n");
        for (const folder of ["work", "tools", "fixtures"]) {
            await mkdir(join(root, folder));
            await writeFile(join(root, folder, "package.json"), "{}");
        }
        execFileSync("git", ["-C", root, "add", "-f", "fixtures/package.json"]);
        await writeFile(join(root, "fixtures", "pom.xml"), "<project/>");
        const result = await local(root);
        assert.deepEqual(result.gaps, []);
        assert.deepEqual([...result.files.keys()].sort(), ["fixtures/package.json", "tools/package.json"]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

await test("read only ordinary files and never expose scripts, credentials or parse failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "versions-"));
    try {
        const secret = "sensitive-example";
        const pkg = JSON.stringify({
            scripts: { preinstall: "exit 9" },
            dependencies: { "@allurx/js-config": "https://" + secret },
        });
        await writeFile(join(root, "package.json"), pkg);
        await writeFile(join(root, "renovate.json"), secret);
        await mkdir(join(root, "nested"));
        await symlink(join(root, "nested"), join(root, "alias"), "junction");
        await writeFile(join(root, "nested", "pom.xml"), " ".repeat(2 * 1024 * 1024 + 1));
        const result = inspect(await local(root), base);
        assert.equal(result.gaps.length, 3);
        assert.equal(result.rows.find((r) => r.component === "@allurx/js-config")?.state, "unknown");
        assert.ok(!JSON.stringify(result).includes(secret));
        assert.equal(await readFile(join(root, "package.json"), "utf8"), pkg);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

await test("paginate owner results, pin public reads and report truncation and failures", async (t) => {
    const requests: string[] = [];
    const repo = { name: "project", owner: { login: "demo" }, private: false, default_branch: "main" };
    t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
        requests.push(url);
        if (url.includes("/user/repos")) return Response.json([]);
        if (url.includes("/users/demo/repos"))
            return Response.json(url.endsWith("page=1") ? Array.from({ length: 100 }, () => repo) : []);
        if (url.includes("/branches"))
            return Response.json(["main", "dev"].map((name) => ({ name, commit: { sha: pin } })));
        if (url.includes("/git/trees/"))
            return Response.json({
                truncated: true,
                tree: [
                    { path: "../package.json", type: "blob", size: 4 },
                    { path: "package.json", type: "blob", size: 2 },
                ],
            });
        assert.equal(new Headers(init.headers).has("Authorization"), false);
        assert.equal(init.redirect, "error");
        return new Response("private failure", { status: 403 });
    });
    const gaps: string[] = [];
    const results = await discover("demo", gaps);
    assert.equal(results.length, 2);
    assert.ok(requests.some((url) => url.endsWith("page=2")));
    assert.equal(requests.filter((url) => url.includes("raw.githubusercontent.com")).length, 1);
    assert.ok(requests.includes("https://raw.githubusercontent.com/demo/project/" + pin + "/package.json"));
    assert.ok(results.every((r) => r.gaps.length === 3));
    assert.ok(!JSON.stringify(results).includes("private failure"));
    await assert.rejects(discover("../demo", gaps));
});

await test("restrict a remote scan to explicit names without account enumeration", async (t) => {
    const requests: string[] = [];
    t.mock.method(globalThis, "fetch", (url: string) => {
        requests.push(url);
        return new Response("", { status: 404 });
    });
    const gaps: string[] = [];
    await discover("demo", gaps, [], ["allowed", "../other"]);
    assert.deepEqual(requests, ["https://api.github.com/repos/demo/allowed"]);
    assert.deepEqual(gaps, ["repos/demo/allowed: HTTP 404", "invalid repository", "no visible repositories"]);
});
