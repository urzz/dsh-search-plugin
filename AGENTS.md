# 开发约定

构建、验证、安装与发布入口保留在 [README.md](README.md)。本包采用 strict TypeScript ESM；DSH 宿主包使用 peerDependencies 与 rc.2 开发基准，不放入 runtime dependencies。

## 会话查询约束

- 跨工作区会话查询只通过原生 `sessionQuery` 读取当前实例可见语料；在独立作用域中复用原生 SQLite provider，不解析自定义日志、不恢复或改写目标会话。权限检查必须先于所有语料读取；提供者诊断只写 Host 日志。
- 会话查询测试使用临时目录中的原生 JSONL persistence 和 SQLite provider，验证跨工作区读取、权限边界、冷会话不激活与持久化内容不变；不得接触真实用户会话。
