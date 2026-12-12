/*
 * Copyright 2026 allurx
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inventory, latest, upstream } from "../src/upstream.ts";

await test("stable targets exclude previews and compare numeric components", () => {
    assert.equal(latest(["3.9.16", "4.0.0-rc-7", "3.10.3", "3.10.2"]), "3.10.3");
    assert.throws(() => latest(["2.0.0-beta.1"]));
});

await test("inventory preserves aliases, nested locks and Maven property references", () => {
    const files = new Map([
        ["site/package.json", JSON.stringify({ devDependencies: { compiler: "npm:typescript@7.0.2" } })],
        [
            "site/package-lock.json",
            JSON.stringify({ packages: { "node_modules/a/node_modules/b": { version: "1.2.3" } } }),
        ],
        [
            "pom.xml",
            "<properties><lib.version>1.2.3</lib.version></properties><dependency><groupId>org.example</groupId><artifactId>lib</artifactId><version>${lib.version}</version></dependency>",
        ],
    ]);
    assert.deepEqual(
        inventory({ source: "test", files, gaps: [] }).map((e) => [e.component, e.actual]),
        [
            ["typescript", "7.0.2"],
            ["b", "1.2.3"],
            ["org.example:lib", "1.2.3"],
        ]
    );
});

await test("unlisted packages remain unverified without contacting public sources", async () => {
    const files = new Map([["package.json", JSON.stringify({ dependencies: { "@private/internal": "1.0.0" } })]]);
    const rows = await upstream([{ source: "fixture", files, gaps: [] }]);
    assert.equal(rows[0]?.reason, "outside public catalog");
    assert.deepEqual(rows[0].baseline, ["1.0.0"]);
    await assert.rejects(upstream([], ["../private"]));
});

await test("keep excluded example coordinates visible and distinguish aliased lock entries", () => {
    const pom = "<groupId>org.example</groupId><artifactId>demo</artifactId><version>2.2.6.RELEASE</version>";
    const files = new Map([
        [".github/renovate.json", '{"ignorePaths":["articles/**"]}'],
        ["articles/sample/pom.xml", pom],
        ["modules/articles/pom.xml", pom],
        [
            "package-lock.json",
            JSON.stringify({ packages: { "node_modules/@typescript/old": { name: "typescript", version: "6.0.3" } } }),
        ],
    ]);
    const entries = inventory({ source: "test", files, gaps: [] });
    assert.equal(entries[0]?.renovateIgnorePath, "articles/**");
    assert.equal(entries[0].actual, "2.2.6.RELEASE");
    assert.equal(entries[1]?.renovateIgnorePath, undefined);
    assert.equal(entries[2]?.installedAs, "@typescript/old");
    assert.equal(entries[2].component, "typescript");
});

await test("show the newest eligible npm release without advancing the observation window", async (t) => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    const old = "2025-01-01T00:00:00.000Z";
    const metadata = {
        "dist-tags": { latest: "2.1.0" },
        versions: { "2.1.0": {}, "2.0.9": { deprecated: "withdrawn" }, "2.0.8": {}, "2.2.0-beta.1": {}, "3.0.0": {} },
        time: { "2.1.0": recent, "2.0.9": old, "2.0.8": old, "2.2.0-beta.1": old, "3.0.0": old },
    };
    t.mock.method(globalThis, "fetch", () => Promise.resolve(Response.json(metadata)));
    const files = new Map([["package.json", '{"devDependencies":{"eslint":"2.0.7"}}']]);
    const [row] = await upstream([{ source: "test", files, gaps: [] }]);
    assert.equal(row?.reason, "minimum release age");
    assert.equal(row.target, "2.1.0");
    assert.equal(row.eligibleTarget, "2.0.8");
});

await test("stop new lookups on a rate-limited host without losing other sources", async (t) => {
    let limited = 0;
    t.mock.method(globalThis, "fetch", (url: string) => {
        if (url.startsWith("https://nodejs.org/"))
            return Promise.resolve(Response.json([{ version: "v26.0.0", lts: "example" }]));
        limited++;
        return Promise.resolve(new Response(null, { status: 429 }));
    });
    const files = new Map([
        [".node-version", "26.0.0"],
        [
            "pom.xml",
            ["clean", "compiler", "deploy", "help", "jar", "install"]
                .map(
                    (name) =>
                        `<groupId>org.apache.maven.plugins</groupId><artifactId>maven-${name}-plugin</artifactId><version>1.0.0</version>`
                )
                .join(""),
        ],
    ]);
    const rows = await upstream([{ source: "test", files, gaps: [] }]);
    assert.ok(limited > 0 && limited <= 4);
    assert.equal(rows[0]?.reason, "match");
    assert.equal(rows.filter((row) => row.reason === "source rate limited").length, 6);
    assert.ok(rows.slice(1).every((row) => !row.target));
});
