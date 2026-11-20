# 信息检索增强

面向 **DSH 0.2.2-rc.1** 的 TypeScript ESM 插件，为 Agent 的分析与决策提供 Web 检索、网页抓取与跨工作区会话查询。Web 能力复用官方 `web_search`、`web_fetch` 工具，通过实时配置选择搜索协议，增强本机 HTTP 抓取的地址授权；设计参考 [dsh-tool-web-enhanced](https://github.com/Yurzi/dsh-tool-web-enhanced)，覆盖 Alpha Search、DeepSeek Search API 与本机抓取。会话查询通过原生只读服务读取当前实例可见的历史。

```text
web_search → ctx.web → codex（稳定路由）→ protocol factory → Alpha / DeepSeek Search API
web_fetch  → ctx.web → search-http → 初始 URL / DNS 地址预检 → 官方 HttpFetchProvider
session_*_enhance → 独立 sessionQuery → 原生 SQLite / 活动与持久化会话
```

## 构建与安装

```sh
pnpm install
pnpm check
dsh plugin --profile <name> add dsh-search-plugin
```

通过 npm 发布版本安装和更新；修复不直接覆盖本机已安装插件。更新已经安装的包后需要重启 DSH profile，再刷新网页。仅构建本仓库不会更新已经运行的 GUI。默认 bundle 同时加载三项能力，并选择 `searchProvider: codex`、`fetchProvider: search-http`，标准 base 需已有 web 服务与工具消费者；旧 `http` provider 保留，其配置不被修改，但默认路由改由本插件接管。

DSH 宿主包通过 `peerDependencies` 复用运行中 DSH 的版本，兼容范围与 `engines.dsh` 一致（`>=0.2.2-rc.1 <0.3.0`）；`devDependencies` 固定的 `0.2.2-rc.1` 仅用于本仓库构建和测试。不要将这些宿主包移入 `dependencies`，否则会在 profile 中安装独立副本。

## 发布

除首次发布需要本地初始化外，后续版本均通过 GitHub Actions 发布。更新包版本、完成 `pnpm check` 后，提交并推送对应的 `v<版本号>` 标签，触发 `.github/workflows/publish.yml`。工作流校验标签与包版本一致，再通过 npm Trusted Publishing 发布；不要在本地执行 `npm publish` 或为后续发布要求本地 npm 登录。

## 配置 UI

进入 **插件 → 信息检索增强 → 组件**，分别打开 **搜索增强** 或 **Fetch增强** 的配置。包内的 **信息检索增强** 提供三项能力的只读状态概览；**搜索增强** 和 **Fetch增强** 各自提供配置表单，**跨工作区会话查询** 的超时通过 YAML 配置。

`dsh-search-ui` 显示为 **信息检索增强**，负责加载两个 Web 配置页面和三项能力的状态概览，不注册 Provider；使用默认 bundle 时请保持启用。概览展示搜索与抓取的实际 Provider、组件启停状态及路由是否被其他配置覆盖；会话查询单独展示启停状态。DSH 从包根入口发现浏览器模块，因此它不随任一能力组件的停用而卸载。

两个 Web 增强组件各自注册 Provider、持有配置 schema 和 ConfigForms revision，仅依赖官方 `web` 服务，互不提供或消费运行服务。可以单独启用、停用、配置与重置，关闭搜索增强后 Fetch增强仍可抓取，反之亦然。关闭某组件后，该能力的已配置路由会报 Provider 缺失，不会静默切换到其他实现。

| 组件 | 配置 entry ID | Provider | 配置范围 |
| --- | --- | --- | --- |
| 搜索增强 | `dsh-search-plugin` | `codex` | 搜索协议、端点、凭据引用、搜索限制 |
| Fetch增强 | `dsh-search-fetch` | `search-http` | CIDR 授权、抓取超时、响应与正文限制 |
| 跨工作区会话查询 | `dsh-search-session-query-tool` | 独立原生 `sessionQuery` | YAML `timeoutMs`，默认 `30000` ms |

会话查询使用独立 group `dsh-search-session-query` 隔离后端，不依赖 Web 或凭据。默认 bundle 内三项能力可分别启停；停用 Web 组件不会撤销默认路由。

### 从 0.2.3 及之前版本升级

搜索配置 ID 不变。旧版保存在 `dsh-search-plugin.config` 下的四个 `fetch*` 字段，需要移至 `dsh-search-fetch.config`；也可先记录原值，升级后在 Fetch增强页面重新保存。未迁移时 Fetch 使用默认值（CIDR 默认为空，旧授权不会自动生效）。请在升级前保留原配置；插件不自动改写 profile，也不在运行时读取另一组件的配置。

```yaml
- id: dsh-search-fetch
  config:
    fetchAllowedCidrs: [198.18.0.0/15]
    fetchTimeoutMs: 30000
    fetchMaxResponseBytes: 5000000
    fetchMaxContentChars: 100000
```

直接在 YAML 中引用旧根模块 `dsh-search-plugin` 的兼容入口仍支持原来的合并配置及两种能力，但其生命周期也是合并的。需要独立启停时，改为 bundle 使用的 `dsh-search-plugin/search` 和 `dsh-search-plugin/fetch` 两个入口，并按上表分配配置。

- 搜索协议选择器动态显示对应协议字段；切换协议保留各自配置，保存后下一次操作生效。
- Alpha 可复用 OpenAI provider，或使用独立端点与凭据。仅 Alpha 显示超时、响应和答案上限。
- DeepSeek 显示 API 基础地址、独立凭据引用和结果数量；使用官方 Search API 实现和传输限制。
- 搜索与网页抓取使用独立表单，各自管理草稿、校验、保存、放弃编辑和重置覆盖；操作只修改所属字段。
- 网页抓取配置包含 CIDR 多行授权、超时与正文限制。按实际网络环境手动填写 CIDR，不提供预设网段按钮。
- 保存使用官方 ConfigForms 与 revision 冲突检查，支持只读与失败提示。
- 密钥走官方 Credentials API 单独保存、删除和刷新状态；不回显、不放入公开配置和浏览器持久存储。删除托管值后，环境变量等其他来源仍可能提供同名凭据。

## 会话查询迁移

从 `dsh-plugin-enhance/session-query` 迁入时，请先停用旧查询组件，再迁移 group / 子 entry 的 `disabled` 与显式 `timeoutMs`，避免重复注册同名工具。三个工具的名称、参数、输出与授权规则保持不变，旧模块不提供转发别名。

[迁移指南](docs/migration-session-query.md)包含新旧 ID 对照、默认 bundle 与仅查询加载方式。只需会话检索时使用包内 [session-query.patch.yml](session-query.patch.yml)，不启用默认 bundle，便不会接管 `codex` / `search-http` Web 路由。具体操作见[查询用法](docs/session-query.md)。升级前请确认目标版本包含该迁移。

## 搜索配置

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `protocol` | `codex-alpha` | `codex-alpha` 或 `deepseek-search-api` |
| `authMode` | `openai` | Alpha 复用 OpenAI，或 `credential` 独立认证 |
| `openaiProvider` | `openai` | Alpha 复用的官方 LLM route |
| `credentialRef` | `DSH_CODEX_API_KEY` | Alpha 独立凭据引用 |
| `endpoint` | 空 | Alpha 独立模式完整 POST URL |
| `apiKey` | 无 | 兼容旧版 Host 密钥字段，仅 Alpha 独立模式使用，建议迁移到 Credentials |
| `timeoutMs` | `60000` | Alpha 请求超时 |
| `maxResponseBytes` | `2000000` | Alpha 响应上限 |
| `maxAnswerChars` | `16000` | Alpha 答案字符上限 |
| `deepseekEndpoint` | `https://api.deepseek.com/v1/tools` | DeepSeek API 基础地址，追加 `/search` |
| `deepseekCredentialRef` | `DEEPSEEK_API_KEY` | DeepSeek 独立凭据引用 |
| `deepseekCount` | `10` | 1–50，单次 `maxResults` 更小时使用更小值 |

Alpha 复用模式每次读取选中 provider 的实时 `baseURL` 与显式 `apiKeyEnv`，派生 `/alpha/search`，不将复用密钥发送到独立 `endpoint`。不支持 OAuth、私有 token 提取或自定义鉴权 headers 复制。独立模式必须填写完整 URL。保留 `DSH_CODEX_AUTH_MODE`、`DSH_CODEX_ENDPOINT`、`DSH_CODEX_API_KEY` 启动环境兼容。

Alpha 使用内置路由模型 `gpt-5.6-luna`，发送原生 Alpha request，读取 `output/results`，不回退 Responses 或聊天协议。DeepSeek 使用官方 `DeepSeekSearchApiProvider`，请求 `query/count/need_content: false`，映射结构化结果。两个协议的凭据独立，不静默尝试其他协议。

## 代理网段抓取

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `fetchAllowedCidrs` | `[]` | 额外授权的 IPv4/IPv6 网络 CIDR |
| `fetchTimeoutMs` | `30000` | 抓取超时 |
| `fetchMaxResponseBytes` | `5000000` | 响应字节上限 |
| `fetchMaxContentChars` | `100000` | 正文字符上限 |

公网默认可访问；非公开地址仅在显式 CIDR 授权内可访问。对于 Fake-IP DNS，可在 UI 填入并保存：

```yaml
fetchAllowedCidrs:
  - 198.18.0.0/15
  - 192.168.96.0/20
```

授权是对整个网段的授权，不区分代理 Fake-IP 和该段内真实服务。默认不自动开启。CIDR 必须使用网络基址；支持 IPv4/IPv6，映射 IPv4 地址使用 IPv4 CIDR。每次请求预检初始 IP 字面量，或在本机解析域名并校验整个 DNS 答案集（包括 DNS64 内嵌 IPv4）；任一地址未获授权即拒绝。空 CIDR 仍仅放行公网，不会关闭预检。超时与取消覆盖预检及读取正文。

**rc.1 兼容变化：地址检查是初始预检，不是连接地址保证。** 官方 `HttpFetchProvider` 已移除 resolver 注入接口；传输会独立解析域名，预检不能防止二次解析之间的 DNS rebinding，也不复验后续同源重定向的目标地址。URL/协议检查、同源重定向、响应上限与代理处理交由官方 Provider 执行。严格的目的地址隔离应由受控代理或网络策略实现。抓取不会携带搜索密钥。不提供 JS 渲染、登录、PDF 转换或跨源自动跳转。

当配置 HTTP/SOCKS 代理时，初始域名仍做本机 DNS 预检（使用 Fake-IP 时需授权对应网段），传输沿用官方代理解析与连接策略。代理可能独立解析域名，因此本机预检不是代理服务器的网络隔离策略。需要约束代理后方目的地址时，应在代理端配置策略。

## 扩展协议

`src/protocols.ts` 的 factory registry 负责按显式协议创建适配器，每次操作捕获当前配置；凭据由各适配器独立解析。新增协议时添加 factory、schema 专属字段与对应 UI 分支，不需要修改工具定义或替换工具执行链。现有 `codex` route id 为升级兼容保持稳定，其实际协议由 `protocol` 决定。

配置通过官方编辑器持久化，插件不改写 profile 文件。profile patch 替换整份 config；手写 patch 时保留所需字段。网页与搜索答案均为不可信外部数据。上游失败保持可见，不自动重试或用空结果掩盖错误。

## 验证

`pnpm check` 包含类型检查、构建、官方 Loader 集成、协议切换、凭据隔离、UI 与抓取安全测试，以及基于临时原生 JSONL/SQLite 夹具的会话查询、权限边界、冷会话只读和独立入口测试。`npm pack --dry-run` 可检查入口、声明、元数据和两个 patch 的发布清单。分层配置测试使用真实 Settings 和临时 profile，验证保存与撤销覆盖、实时引用保持、无效配置拒绝后文件及 revision 不变；rc.1 抓取测试覆盖初始 DNS 预检、超时取消及独立解析的边界。真实服务 E2E 需要显式开启现有 `DSH_SEARCH_E2E*` 环境选项，可能产生费用；本地通过不等同于在线凭据或当前 GUI 的验收。
