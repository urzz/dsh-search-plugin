# 从插件增强迁移会话查询

跨工作区会话查询迁入 `dsh-search-plugin`，与搜索增强、Fetch增强一起组成信息检索能力。工具名及调用协议保持不变：`session_search_enhance`、`session_event_read_enhance`、`session_query_enhance`。工具用法见[会话查询](session-query.md)。本说明适用于包含此迁移的版本；升级前请确认目标版本包含新入口与独立 patch。

## 先停旧，再启新

1. 记录旧查询 group 和子 entry 各自的 `disabled` 值，以及子 entry 中显式配置的 `timeoutMs`。没有显式超时则继续使用默认 `30000` ms；原来禁用的层级迁移后仍须禁用。
2. 停用旧查询 group；自定义配置直接加载旧模块的，也要停止该 entry。不要同时启用两个包中的查询实现，否则会重复注册同名工具。
3. 选择下方一种加载方式，把旧配置映射到新 ID，再启动新组件。删除旧查询专用的 patch 覆盖与模块引用；旧入口不提供转发别名。插件更新和工作区批量归档继续由 `dsh-plugin-enhance` 提供。

| 项目 | 旧值 | 新值 |
| --- | --- | --- |
| 模块 | `dsh-plugin-enhance/session-query` | `dsh-search-plugin/session-query` |
| 隔离 group ID | `dsh-plugin-enhance-session-query` | `dsh-search-session-query` |
| 子 entry ID | `dsh-plugin-enhance-session-query-tool` | `dsh-search-session-query-tool` |
| 超时配置 | 子 entry 的 `config.timeoutMs` | 同一字段，最小 `1000` ms，默认 `30000` ms |

例如原 group 被禁用、子 entry 未禁用且超时为 `45000`，迁移后的覆盖为：

```yaml
- id: dsh-search-session-query
  disabled: true
- id: dsh-search-session-query-tool
  disabled: false
  config:
    timeoutMs: 45000
```

这里的值只用于说明，实际应保留旧配置值。profile patch 会替换整份 `config`，请保留所需字段。

## 默认 bundle：同时需要 Web 与会话检索

正常启用 `dsh-search-plugin` bundle 会加载搜索、Fetch、会话查询与共享概览。查询组件位于独立的 `sessionQuery` 作用域，关闭其中任一能力不卸载另外两项。将上面的配置覆盖放在 profile 的用户 patch 中。

默认 bundle 会设置 `web.searchProvider: codex` 和 `web.fetchProvider: search-http`。**只关闭搜索或 Fetch 组件不会撤回这两条路由**：对应工具会报 Provider 缺失，不会回退到原 Provider。只需要会话查询时，采用下面的独立 overlay。

## 独立 overlay：只需要会话查询

包内[独立 patch](../session-query.patch.yml)只插入查询 group，不修改 Web 路由，不加载搜索、Fetch、共享概览或凭据服务。它使用相对模块路径 `./lib/session-query.js`；DSH 的 `--patch` 加载器会将路径锚定到该 patch 所在目录，所以可从其他 profile 加载构建后的包。

1. 准备包含构建产物和依赖的包目录。本地仓库先执行 `pnpm install` 和 `pnpm check`；也可使用 profile 中已安装的包含此实现的包。
2. 确保默认 bundle 未启用。如果包已列在 profile 清单的 `dsh.profile.bundles`，从该列表移除 `dsh-search-plugin`，保留 `dependencies` 中的包；不要卸载依赖。安装命令可能自动把 bundle 加入列表，应在启动 profile 前完成此选择。
3. 通过额外 overlay 启动。将示例路径替换为实际包目录：

```sh
dsh --profile <name> --patch /absolute/path/to/dsh-search-plugin/session-query.patch.yml
```

若要迁移 `disabled` 或 `timeoutMs`，把对应覆盖保存为自己的 patch 文件，并放在独立入口之后。`--patch` 可重复，额外 overlay 在 profile 用户层之后按顺序应用：

```sh
dsh --profile <name> \
  --patch /absolute/path/to/dsh-search-plugin/session-query.patch.yml \
  --patch /absolute/path/to/session-query-settings.patch.yml
```

也可以将独立 patch 的 `insert` 放入自己的用户 patch，但复制时须把 `name: ./lib/session-query.js` 改成实际模块绝对路径，或在 profile 可解析此包时改用 `name: dsh-search-plugin/session-query`。保留 group 的 `isolate.sessionQuery: true` 和子 entry 的 `config: {}`；单独直接挂载模块不能提供这层隔离。默认 bundle 与独立 overlay 二选一，不同时加载。

独立模式仍需 DSH 提供 `tools`、`sessions`、`agents` 和 `sandboxPolicy`，无需 `web`、搜索凭据或 Web Provider。查询后端在该作用域内自行建立原生内存 SQLite 索引，不替换原生工具使用的根 `sessionQuery` 服务。

## 迁移后的检查

- 插件列表中的查询组件应位于新包下；三个工具只注册一次。默认 bundle 的「信息检索增强」概览可显示其启停状态，超时通过 YAML 配置，本次不提供查询专属表单。
- 在允许的只读权限下检索一条已知历史记录，再把命中的 `header.id` 和 `bestMatch.seq` 交给读取工具。授权规则、输出结构及完整正文保持原样；受限模式仍须单次审批。
- 禁用查询 group 或子 entry 会同时释放查询工具及其内存后端，重新启用后首次搜索重建索引。原生会话工具、其他信息检索组件和历史文件保持不变；不会恢复冷会话或启动目标 Agent。
