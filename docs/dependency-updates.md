# 依赖更新

Renovate 负责发现版本更新、创建 PR，并在项目检查通过后合并符合策略的更新；共同策略由根 [default.json](../default.json) 维护。项目的验证、分支保护和发布流程仍由项目自己负责。

## 跨仓库版本核对

在可信的 allurx-build 检出根目录，用 `.node-version` 指定的 Node.js 和随附的 npm 运行。先核对本地提交和工作区差异。命令使用原生 TypeScript，无需安装扫描对象的依赖。

```shell
npm run versions -- --owner allurx
npm run versions -- --repo ../app --repo ../other
npm run --silent versions -- --owner allurx --only aura --repo ../aura --json
```

不传参数时只检查当前共享工程。可组合账号扫描与本地目录，两份结果各自保留。指定 `--only` 时仅请求该账号下列出的远端仓库，多个名称分别传入。默认分支、常用开发或发布分支（dev、develop、development、main、master）及根 Renovate 配置中的字面目标分支分别核对，其他长期分支可用 `--branch` 追加。每个分支按提交 SHA 读取，工作区按当前文件读取。只授权单一分支时应单独核对其检出目录。

- 基线来自根 `.node-version` 和 `package.json` 中的 `@types/node`。工具声明的 Node.js 最低主版本随根 `.node-version` 更新。组件按 GitHub 正式版本 tag 分组取最高稳定版本，工作流和 Action 比较 tag 对应的真实 commit SHA。正式升级前核对 Release、制品与兼容声明。开发环境可以先升级，固定在旧提交的发布辅助工具继续使用该提交的运行环境。
- 远端账号扫描默认只覆盖公开结果。若已有最小只读权限的 `GH_TOKEN`，账号发现还会合并该令牌有权访问的仓库并按 owner 筛选。不要把令牌写在命令里。公开配置按固定提交从原始文件服务读取，令牌只发给 GitHub API。仅查本地目录也会查询共享库的正式 tag。网络或限流导致基线缺失时保留可读结果。
- 按工作流或 Action 的 `uses`、Renovate 的 `extends`、JS Config 直接依赖和 Maven 父 POM 的并集识别接入。递归查找嵌套工程和模板，比较最近的版本文件、engines、清单及 npm 锁文件工作区声明和实际解析版本。模板独立生成锁文件。相同技术栈本身不代表接入。
- JSON 中 `base` 是基线，`coverage` 是可见范围，`results` 按来源列出接入依据、路径、实际值和目标值。先看全局及各来源的 `gaps` 和 `unknown`，再核对 `drift`。审查 `exception` 时确认工作区链接和共享库本地预设仍有依据。`unconnected` 不自动进入升级范围。退出码 0 表示所查范围内未发现偏差，1 表示存在偏差，2 表示参数错误、检查不完整或结果未知。
- 工具只读普通配置文件，不执行被查工程的脚本。本地 Git 仓库根目录需要可用的 Git。检查时排除 Git 忽略的未跟踪内容，保留已跟踪的配置和尚未暂存的新工程。所有目录均跳过链接、.git、依赖目录和常见生成目录。每类列表最多 5 页，每页 100 条，每次最多 100 个远端仓库、每仓 10 个分支，每份快照最多 250 个配置文件，每文件 2 MiB。本地最多遍历 50,000 个条目、32 层目录。受限、超限、未读和截断须单列复查。
- 只识别常规单行 YAML 引用、JSON 配置、直接版本和显式 Maven 父坐标。动态表达式、JSONC、YAML 别名、复杂继承及非 npm 锁文件需人工核对。只读报告不证明私库全覆盖，也不代替安装、PR 检查或部署结果。

升级前后使用相同范围对照。结合 Dependency Dashboard 核实等待调度、限流、失败和已有 PR，再按各仓约定验证、合并和核对生产产物。可使用 [allurx-upgrade](https://github.com/allurx/agent-skills/tree/main/skills/allurx-upgrade) 协调这一过程。

## 接入

1. 为目标仓库安装并授权 Renovate GitHub App，完成 onboarding。
2. 将 [Renovate 调用示例](../examples/renovate.json)复制为 `.github/renovate.json`，并纳入仓库默认分支。将 `extends` 固定到已发布的工作流版本；示例把更新 PR 发往 `dev`，直接在 `main` 开发时修改 `baseBranchPatterns`。共同策略由 preset 继承，项目只保留自己的目标分支和必要差异。

3. 核对目标分支的既有保护规则。采用 PR 保护的发布分支保留完整 required checks，例如 Kit 的 `verify / Maven verify` 与 `Selenium browser verification`、站点的 `site / verify`；仅生产部署时运行的 `site / deploy` 不属于 PR 必需检查。直接推送流程和开发分支保持原有规则，无需为接入 Renovate 强制 PR 或新增绕过规则。
4. 在首次更新 PR 中核对目标分支、版本变更和完整检查，确认 Renovate 实际按共享策略运行。

本仓库的工作流与 preset 使用 `workflows-vX.Y.Z` tag。workflows 2.0.0 的共享策略为 Actions 和 preset 引用提供对应的版本识别规则，更新时保留组件前缀，并继续为 Actions 固定完整 commit SHA。迁移旧引用时同时升级 preset，不能只修改 tag 注释后继续使用缺少该规则的旧策略。

共享策略使用 `platformAutomerge: false`，并保留默认的 [`ignoreTests: false`](https://docs.renovatebot.com/configuration-options/#ignoretests)：Renovate 等待全部外部状态检查通过后再自行合并，不仅等待分支保护中列出的 required checks。既有分支保护继续约束合并结果；配置文件、App 授权和实际检查缺一不可。行为说明见 [Renovate 自动合并文档](https://docs.renovatebot.com/key-concepts/automerge/)。

## 常规版本更新

常规 patch、minor 和 digest 更新在完整检查通过后可自动合并；major 更新、`0.x` 的 minor 更新、基础配置包、父 POM 和本仓库工作流更新保留人工审核。关联包采用 `config:recommended` 提供的分组，其余更新保留独立 PR。具体匹配、时间和并发设置以 [default.json](../default.json) 为准。

npm 常规版本更新遵循 `security:minimumReleaseAgeNpm` 的发布年龄要求，达到预设观察期后再提出更新。该要求的范围与例外见 [Renovate npm 安全预设](https://docs.renovatebot.com/presets-security/#minimumreleaseagenpm)，不能把它当作对新依赖的安全审计。

Maven、npm、Actions 和 Node.js 的版本声明保留在工具原生文件中。项目直接使用的工具由项目声明，`@allurx/js-config` 的 peer 范围只表达兼容性；升级时同时核对运行时、类型声明、插件和锁文件。

## 漏洞告警与修复

GitHub [Dependabot alerts](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-alerts) 根据依赖图报告已知漏洞；Renovate 读取告警，对已识别且有可用修复版本的依赖尝试创建安全修复 PR。仓库需启用依赖图和告警功能，并允许 Renovate App 读取 Dependabot alerts。常规版本更新仍由 `.github/renovate.json` 管理，这些告警设置是独立的 GitHub 功能。

读取告警不保证生成修复 PR。对于仅存在于 npm 锁文件中的间接依赖，Renovate 当前不能直接为它生成定向安全修复 PR；直接依赖的常规升级也不保证会修复其间接依赖。能力边界见 [Renovate 间接依赖说明](https://docs.renovatebot.com/key-concepts/minimum-release-age/#what-happens-to-transitive-dependencies)，其他包管理器须按各自支持范围判断。

Renovate 能创建的安全修复 PR 不受常规更新时间表限制，并使用独立的并发额度，最多同时 5 个，不占用常规更新的 5 个名额；它们保留人工确认，完整检查通过后再合并。具体行为见 [Renovate 漏洞告警配置](https://docs.renovatebot.com/configuration-options/#vulnerabilityalerts)。

出现告警后：

1. 在 GitHub 的 Dependabot alerts 中核对受影响版本、修复版本和依赖路径，结合实际构建与运行方式判断影响。
2. 没有修复 PR 时，检查 Renovate 的依赖提取结果与扫描日志。对于 npm 间接依赖，优先升级引入它的直接依赖；现有版本范围允许修复版本时，也可由包管理器更新锁文件。
3. 运行项目完整检查，并在实际依赖树和锁文件中核对受影响版本已移除或替换为修复版本；GitHub 更新依赖图后，再确认告警状态。PR 检查通过不能单独证明漏洞已修复。

## 合并与后续验证

站点依赖 PR 合入生产分支后，由该分支的正常 push CI 重新验证并部署实际提交。以 `dev` 开发的项目仍需正常集成到发布分支；依赖更新本身不创建版本 tag 或发布制品。项目无需在 CI 中另写合并脚本，部署使用生产分支同次运行的产物。

检查失败、冲突或基础包升级需要兼容修改时，在 PR 中处理并重新验证准确 head。不要绕过适用的 required checks、降低测试要求或把重新运行旧结果当作新版本验证。

## 核对上游版本

在共享仓库运行 `npm run --silent versions -- --upstream --repo ../kit --json`。保留原有基线检查，另在 `releases` 中列出配置或锁文件的实际值、共享工程声明集合、查询时间、官方来源、上游目标与复查原因。可与远端扫描组合使用。查询只读取公开元数据，不向上游发送 GitHub 令牌。公开坐标表外的包默认不查询，确认名称公开后可重复指定 `--public-npm 包名`。未覆盖的坐标、读取失败和未解析声明返回退出码 2，不能按已达标处理。

Node.js 和 Temurin 使用最新 LTS，Maven Central 排除预发布，npm 核实 latest 标签及废弃状态，按共享策略的三天观察期列出复查时间。检查 runner-images 的 latest 映射和 Actions 正式发行，同时核对版本注释对应的实际提交。工具只解析常见声明；跨 POM 继承、BOM 最终解析、运行时实际 JDK 补丁、依赖告警和各仓策略覆盖仍须另查。锁定传递依赖的上游差异用于定位引入路径，不应直接覆盖框架的兼容范围。

若 npm 最新版仍在观察期内，`reviewAfter` 给出最早复查时间，`eligibleTarget` 给出不高于 latest 且已满三天的最高非废弃稳定版（如有）。采用前仍需核对项目约束。别名依赖通过 `installedAs` 标明安装名称。根 Renovate 配置中形如 `articles/**` 的明确目录规则通过 `renovateIgnorePath` 标明，相关声明仍保留在结果中。

上游返回 HTTP 429 时，检查器停止本轮对该主机的新请求，受影响的坐标标记为 `source rate limited`，保留检查不完整状态。托管 Renovate 的限流与本地检查相互独立。若面板同时出现依赖查询失败和分组更新错误，先核对该次任务日志，在限流解除后复查。不要强制重试整批更新。

共享 CI 显式安装 npm 12。编译和类型检查直接调用 TypeScript 7 的 npm 别名，typescript-eslint 仍通过 TypeScript 6 的 JavaScript API 工作。变更这两条路径时分别运行类型检查、lint 和真实 tarball 消费者测试。
