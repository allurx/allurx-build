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
