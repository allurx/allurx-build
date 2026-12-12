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
    installedAs?: string;
    renovateIgnorePath?: string;
}
interface Release {
    target: string;
    source: string;
    reviewAfter?: string;
    eligibleTarget?: string;
}

// 仅标明根配置中可直接核对的目录规则。文章附件等排除项仍参与检查。
function ignoredDirectories(files: Map<string, string>): string[] {
    const text = files.get(".github/renovate.json") ?? files.get("renovate.json");
    if (!text) return [];
    try {
        const config = JSON.parse(text) as { ignorePaths?: unknown };
        if (Array.isArray(config.ignorePaths))
            return config.ignorePaths.filter(
                (p): p is string => typeof p === "string" && /^(?:[\w-][\w.-]*\/)+\*\*$/.test(p)
            );
    } catch {
        // 配置解析错误由基线检查报告，不能据此标记任何目录。
    }
    return [];
}

export function inventory({ files }: Snapshot) {
    const entries: Entry[] = [];
    const ignored = ignoredDirectories(files);
    for (const [path, text] of files) {
        const renovateIgnorePath = ignored.find((pattern) => path.startsWith(pattern.slice(0, -2)));
        function add(component: string, value?: string, installedAs?: string) {
            const known =
                value && (stable.test(value) || (path.endsWith("pom.xml") && /^\d+(?:\.\d+)+\.RELEASE$/.test(value)));
            const entry: Entry = { path, component, actual: known ? value : null };
            if (installedAs && installedAs !== component && /^[@\w./-]+$/.test(installedAs))
                entry.installedAs = installedAs;
            if (renovateIgnorePath) entry.renovateIgnorePath = renovateIgnorePath;
            entries.push(entry);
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
                        const installedAs = key.split("node_modules/").at(-1);
                        const name = item.name ?? installedAs;
                        if (name && /^[@\w./-]+$/.test(name)) add(name, item.version, installedAs);
                    }
                } else
                    for (const [name, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
                        if (!/^[@\w./-]+$/.test(name) || typeof v !== "string" || v.startsWith("file:")) continue;
                        const alias = /^npm:([@\w./-]+)@([\d.]+)$/.exec(v);
                        add(alias?.[1] ?? name, alias ? alias[2] : v, name);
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

class RateLimited extends Error {}

async function lookup(name: string, read: (url: string) => Promise<string>, now: number): Promise<Release> {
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

    // 与共享的 npm 三天观察期一致。只在最新版本尚未到期时补查可用的稳定版。
    const eligibleAt = (v: string) => Date.parse(pkg.time[v] ?? "") + 3 * 86400000;
    const release: Release = { source, target, reviewAfter: new Date(eligibleAt(target)).toISOString() };
    if (eligibleAt(target) > now) {
        const candidates = Object.keys(pkg.versions).filter(
            (v) =>
                /^\d+\.\d+\.\d+$/.test(v) &&
                v.localeCompare(target, "en", { numeric: true }) < 0 &&
                !pkg.versions[v]?.deprecated &&
                eligibleAt(v) <= now
        );
        if (candidates.length) release.eligibleTarget = latest(candidates);
    }
    return release;
}

export async function upstream(snapshots: Snapshot[], publicNpm: string[] = []) {
    const allowed = new Set(catalog);
    for (const name of publicNpm) {
        if (!/^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9_-][a-z0-9._-]*$/.test(name))
            throw new Error("Invalid public npm name");
        allowed.add(name);
    }
    const now = Date.now();
    const checkedAt = new Date(now).toISOString();

    // 遇到 429 后，本轮不再向同一主机发新请求。其他上游仍可独立核对。
    const limitedHosts = new Set<string>();
    const limited = new Set<string>();
    async function read(url: string) {
        const host = new URL(url).hostname;
        if (limitedHosts.has(host)) throw new RateLimited();
        const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
        if (response.status === 429) {
            limitedHosts.add(host);
            await response.body?.cancel();
            throw new RateLimited();
        }
        if (!response.ok) throw new Error("Unavailable");
        return response.text();
    }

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
                    releases.set(key, await lookup(key, read, now));
                } catch (error) {
                    if (error instanceof RateLimited) limited.add(key);
                }
            }
        })
    );
    return data.flatMap((s) =>
        s.entries.map((e) => {
            const r = releases.get(e.component);
            const reason = !allowed.has(e.component)
                ? "outside public catalog"
                : limited.has(e.component)
                  ? "source rate limited"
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
