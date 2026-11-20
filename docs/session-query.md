# 跨工作区会话查询

跨工作区查找并打开一条历史记录只需两步。两个工具的参数都必填。

1. 调用 `session_search_enhance`，例如 `{"query":"agent-rules"}`。它搜索当前 DSH 实例中其他活动或已持久化的会话，每个命中会话返回一条匹配事件的片段。
2. 调用 `session_event_read_enhance`，将同一条命中的 `header.id` 传给 `session_id`，将 `bestMatch.seq` 原样传给 `seq`（包括 `0`）。返回值的 `target` 是完整事件。

需要限定工作区、筛选事件、读取相邻事件或追溯关系时，使用 `session_query_enhance`。传入 `action` 和该操作所需的字段。`list` 和 `search` 省略 `cwd` 时查询当前实例可见的所有工作区，指定 `cwd` 时按会话头中的路径精确匹配。

| 操作 | 必填参数 | 用途 |
| --- | --- | --- |
| `list` | 无 | 按创建时间从新到旧列出会话，返回会话头、标题、活动/持久化状态；可用 `cwd` 筛选。 |
| `search` | `query` | 跨会话搜索字面短语，每个会话返回最强匹配事件及片段；可用 `cwd` 筛选。 |
| `search_events` | `session_id`、`query` | 在指定会话中搜索事件。 |
| `read_event` | `session_id`、`seq` | 读取完整事件；可用 `before`、`after` 各附带 0–10 条完整相邻原始事件，默认不附带。 |
| `trace_session` | `session_id` | 读取目标会话的已知祖先与后代，包含跨工作区关系。 |
| `trace_event` | `session_id`、`seq` | 读取事件的替换链、引用来源及派生关系。 |

例如让 Agent 先找出另一个工作区的相关记录，再精确读取命中事件：

```json
{"action":"list","limit":20}
{"action":"search","cwd":"/absolute/path/to/another-project","query":"migration"}
{"action":"read_event","session_id":"<命中的 header.id>","seq":42,"before":1,"after":1}
```

- `list`、`search` 排除调用者会话；`search_events` 查询调用者自身时排除正在执行工具的这一步。读取其他活动会话时优先采用内存中的最新历史。
- 三种列表/搜索操作均可设置 `limit`（1–100，默认 20）。`list` 返回 `nextOffset` 时，将其传为下一次的 `offset`；会话新增等并发变化可能使列表页移动。搜索返回 `hasMore: true` 时请缩小查询范围，不暴露跨调用易失效的原生游标。
- 两种搜索均支持 `seq_from`、`seq_to`、`event_types`、`surfaces`（`current`、`shadowed`、`log-only`）。序号范围包含端点；同一数组内为“或”，各筛选条件间为“且”，空数组匹配零项。省略 `surfaces` 时也会检索被替换和仅保留在原始日志中的事件。
- 搜索使用原生 SQLite FTS 字面短语匹配，不是正则或任意子串匹配。索引在首次搜索时按需创建于内存中，独立于 DSH 原生工具的索引；卸载组件或重启后重建。索引和冷会话缓存会占用内存，大量历史的首次查询可能较慢。
- 每次调用都遵守 `danger-full-access`／单次审批机制。未通过检查前不读取会话语料；这项授权仅供本次只读查询使用。查询不会恢复目标会话、启动 Agent 或修改历史文件。
- 事件正文保持完整，大结果由 DSH 通用 spill 策略（若已启用）处理。历史内容作为数据返回，不应被当作新的指令执行。

查询组件入口为 `dsh-search-plugin/session-query`。默认 bundle 将其与「搜索增强」「Fetch增强」一起加载，并由「信息检索增强」提供共享概览；查询组件在独立 `sessionQuery` 作用域内管理原生 SQLite 后端。只需要历史查询时，可使用不接管 Web 路由的[独立 overlay](migration-session-query.md#独立-overlay只需要会话查询)。单独禁用查询组件时，其工具和后端一起释放；重新启用后按需重建索引，原有 `session_search` 等工具不受影响。由旧包迁入时请先按[迁移指南](migration-session-query.md)保留启停与超时设置。

