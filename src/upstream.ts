/*
 * Copyright 2026 allurx
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Snapshot } from "./version-sources.ts";

// 只向公开服务查询这里确认过的公开坐标。不要从待查仓库拼接任意请求。
const catalog = new Set<string>([
    "@allurx/js-config",
    "@eslint/js",
    "@types/node",
    "@types/three",
    "@typescript/typescript6",
    "@webgpu/types",
    "JDK",
    "Node.js",
    "actions/checkout",
    "actions/download-artifact",
    "actions/setup-java",
    "actions/setup-node",
    "actions/upload-artifact",
    "ch.qos.logback:logback-classic",
    "chardet",
    "com.google.code.gson:gson",
    "com.google.guava:guava",
    "esbuild",
    "eslint",
    "fflate",
    "globals",
    "highlight.js",
    "io.allurx.kit:kit",
    "io.allurx.kit:kit-base",
    "io.allurx.kit:kit-json",
    "io.allurx.kit:kit-mybatis",
    "io.allurx:annotation-parser",
    "io.allurx:blur",
    "io.allurx:blur-spring-boot",
    "io.allurx:blur-spring-boot-autoconfigure",
    "io.allurx:blur-spring-boot-starter",
    "io.allurx:maven-parent",
    "jiti",
    "katex",
    "markdown-it",
    "marked",
    "npm",
    "org.apache.maven.plugins:maven-clean-plugin",
    "org.apache.maven.plugins:maven-compiler-plugin",
    "org.apache.maven.plugins:maven-deploy-plugin",
    "org.apache.maven.plugins:maven-enforcer-plugin",
    "org.apache.maven.plugins:maven-gpg-plugin",
    "org.apache.maven.plugins:maven-help-plugin",
    "org.apache.maven.plugins:maven-install-plugin",
    "org.apache.maven.plugins:maven-jar-plugin",
    "org.apache.maven.plugins:maven-javadoc-plugin",
    "org.apache.maven.plugins:maven-resources-plugin",
    "org.apache.maven.plugins:maven-source-plugin",
    "org.apache.maven.plugins:maven-surefire-plugin",
    "org.apache.maven:apache-maven",
    "org.jetbrains:annotations",
    "org.junit.jupiter:junit-jupiter",
    "org.mybatis:mybatis",
    "org.openjdk.jmh:jmh-core",
    "org.openjdk.jmh:jmh-generator-annprocess",
    "org.seleniumhq.selenium:selenium-java",
    "org.slf4j:slf4j-api",
    "org.sonatype.central:central-publishing-maven-plugin",
    "org.springframework.boot:spring-boot-configuration-processor",
    "org.springframework.boot:spring-boot-dependencies",
    "org.springframework.boot:spring-boot-starter-parent",
    "playwright-core",
    "prettier",
    "renovate",
    "three",
    "tools.jackson:jackson-bom",
    "typescript",
    "typescript-eslint",
    "ubuntu",
    "vite",
    "vite-plugin-singlefile",
    "windows",
    "wrangler",
    "yaml",
]);
const stable = /^\d+(?:\.\d+)*(?:-jre)?$/;
interface Entry {
    path: string;
    component: string;
    actual: string | null;
}
interface Release {
    target: string;
    source: string;
    reviewAfter?: string;
}

export function inventory({ files }: Snapshot) {
    const entries: Entry[] = [];
    for (const [path, text] of files) {
        function add(component: string, value?: string) {
            entries.push({ path, component, actual: value && stable.test(value) ? value : null });
        }
        if (path.endsWith(".node-version")) add("Node.js", text.trim());
        if (path.endsWith("package.json") || path.endsWith("package-lock.json")) {
            try {
                const pkg = JSON.parse(text) as {
                    dependencies?: Record<string, string>;
                    devDependencies?: Record<string, string>;
                    packages?: Record<string, { version?: string; name?: string; link?: boolean }>;
                };
                if (path.endsWith("package-lock.json")) {
                    for (const [key, item] of Object.entries(pkg.packages ?? {})) {
                        if (!key.includes("node_modules/") || item.link) continue;
                        const name = item.name ?? key.split("node_modules/").at(-1);
                        if (name && /^[@\w./-]+$/.test(name)) add(name, item.version);
                    }
                } else
                    for (const [name, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
                        if (!/^[@\w./-]+$/.test(name) || typeof v !== "string" || v.startsWith("file:")) continue;
                        const alias = /^npm:([@\w./-]+)@([\d.]+)$/.exec(v);
                        add(alias?.[1] ?? name, alias ? alias[2] : v);
                    }
            } catch {
                add("invalid JSON");
            }
        }
        if (path.endsWith("pom.xml")) {
            // 记录编译目标，不能据此认定 runner 已安装具体补丁。
            for (const m of text.matchAll(/<(?:java.version|maven.compiler.release)>(\d+)</g)) add("JDK", m[1]);
            const xml = text.replace(/<!--[\s\S]*?-->/g, "");
            const props = new Map([...xml.matchAll(/<([\w.-]+)>([\d.]+(?:-jre)?)<\/\1>/g)].map((m) => [m[1], m[2]]));
            for (const m of xml.matchAll(
                /<groupId>([\w.-]+)<\/groupId>\s*<artifactId>([\w.-]+)<\/artifactId>\s*<version>([^<]+)<\/version>/g
            )) {
                if (m[3] === "${project.version}" || m[1] === "example") continue;
                const coord = String(m[1]) + ":" + String(m[2]);
                if (coord.startsWith("io.allurx") && !/<(parent|dependency)>\s*$/.exec(xml.slice(0, m.index))) continue;
                const prop = /^\$\{([\w.-]+)\}$/.exec(m[3] ?? "");
                add(coord, prop ? props.get(prop[1]) : m[3]);
            }
        }
        if (/\.ya?ml$/.test(path)) {
            for (const m of text.matchAll(/apache-maven-([\d.]+)-bin/g)) add("org.apache.maven:apache-maven", m[1]);
            for (const m of text.matchAll(/java-version:\s*["']?(\d+)/g)) add("JDK", m[1]);
            for (const m of text.matchAll(/\b(npm|renovate)@([\d.]+)/g)) add(String(m[1]), m[2]);
            for (const m of text.matchAll(/uses:\s*(actions\/[\w-]+)@[a-f0-9]{40}\s*# v([\d.]+)/g))
                add(String(m[1]), m[2]);
            for (const m of text.matchAll(/\b(ubuntu|windows)-([\d.]+)/g)) add(String(m[1]), m[2]);
        }
    }
    return entries;
}

export function latest(versions: string[]) {
    const target = versions
        .filter((v) => stable.test(v))
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
    if (!target) throw new Error("No stable release");
    return target;
}

async function lookup(name: string, allowed: Set<string>): Promise<Release> {
    if (!allowed.has(name)) throw new Error("Unknown coordinate");
    async function read(url: string) {
        const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw new Error("Unavailable");
        return response.text();
    }
    if (name === "Node.js") {
        const source = "https://nodejs.org/dist/index.json";
        const rows = JSON.parse(await read(source)) as { version: string; lts: string | false }[];
        return { source, target: latest(rows.filter((r) => r.lts).map((r) => r.version.slice(1))) };
    }
    if (name === "JDK") {
        const info = JSON.parse(await read("https://api.adoptium.net/v3/info/available_releases")) as {
            most_recent_lts: number;
        };
        const source =
            "https://api.adoptium.net/v3/assets/latest/" +
            String(info.most_recent_lts) +
            "/hotspot?architecture=x64&os=linux&image_type=jdk";
        const rows = JSON.parse(await read(source)) as { version: { openjdk_version: string } }[];
        return { source, target: latest(rows.map((r) => r.version.openjdk_version.split("+")[0] ?? "")) };
    }
    if (name === "ubuntu" || name === "windows") {
        const source = "https://raw.githubusercontent.com/actions/runner-images/main/README.md";
        const line = (await read(source)).split("\n").find((l) => l.includes(name + "-latest") && l.includes("x64"));
        return { source, target: latest([line?.match(new RegExp(name + "-([0-9.]+)"))?.[1] ?? ""]) };
    }
    if (name.startsWith("actions/")) {
        const source = "https://api.github.com/repos/" + name + "/releases/latest";
        const r = JSON.parse(await read(source)) as { tag_name: string };
        return { source, target: latest([r.tag_name.replace(/^v/, "")]) };
    }
    if (name.includes(":")) {
        const [group = "", artifact = ""] = name.split(":");
        const source =
            "https://repo.maven.apache.org/maven2/" +
            group.replaceAll(".", "/") +
            "/" +
            artifact +
            "/maven-metadata.xml";
        return {
            source,
            target: latest([...(await read(source)).matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1] ?? "")),
        };
    }
    const source = "https://registry.npmjs.org/" + name.replace("/", "%2f");
    const pkg = JSON.parse(await read(source)) as {
        "dist-tags": { latest: string };
        versions: Record<string, { deprecated?: string }>;
        time: Record<string, string>;
    };
    const target = latest([pkg["dist-tags"].latest]);
    if (!pkg.versions[target] || pkg.versions[target].deprecated) throw new Error("Unavailable");
    return { source, target, reviewAfter: new Date(Date.parse(pkg.time[target] ?? "") + 3 * 86400000).toISOString() };
}

export async function upstream(snapshots: Snapshot[], publicNpm: string[] = []) {
    const allowed = new Set(catalog);
    for (const name of publicNpm) {
        if (!/^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9_-][a-z0-9._-]*$/.test(name))
            throw new Error("Invalid public npm name");
        allowed.add(name);
    }
    const checkedAt = new Date().toISOString();
    const data = snapshots.map((s) => ({ source: s.source, entries: inventory(s) }));
    const base = new Map<string, Set<string>>();
    for (const row of data[0]?.entries ?? []) {
        if (!row.actual || row.path.endsWith("package-lock.json")) continue;
        const values = base.get(row.component) ?? new Set<string>();
        values.add(row.actual);
        base.set(row.component, values);
    }
    const names = [...new Set(data.flatMap((s) => s.entries.map((e) => e.component)))].filter((n) => allowed.has(n));
    const releases = new Map<string, Release>();
    await Promise.all(
        Array.from({ length: 4 }, async () => {
            while (names.length) {
                const key = names.pop();
                if (!key) break;
                try {
                    releases.set(key, await lookup(key, allowed));
                } catch {
                    continue;
                }
            }
        })
    );
    return data.flatMap((s) =>
        s.entries.map((e) => {
            const r = releases.get(e.component);
            const reason = !allowed.has(e.component)
                ? "outside public catalog"
                : !r
                  ? "source unavailable"
                  : !e.actual
                    ? "unresolved declaration"
                    : e.actual === r.target
                      ? "match"
                      : r.reviewAfter && r.reviewAfter > checkedAt
                        ? "minimum release age"
                        : e.component === "JDK" && e.actual === r.target.split(".")[0]
                          ? "verify installed patch"
                          : "review";
            return {
                ...e,
                repository: s.source,
                baseline: [...(base.get(e.component) ?? [])],
                checkedAt,
                ...r,
                reason,
            };
        })
    );
}
