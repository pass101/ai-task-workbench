# 架构与接口

```text
浏览器原生前端
  │ 同源 JSON HTTP / 下载
本机 Node.js HTTP Server（127.0.0.1）
  ├─ 输入、来源与状态校验
  ├─ 单工作者任务队列 ── DeepSeek / OpenAI-compatible 文本接口 / 显式 Codex CLI 文本调用
  ├─ GSB 评审、结果快照、Markdown/JSON 导出
  └─ 串行原子写入 .data/workbench.json
```

## 任务生命周期

AI：`queued → running → completed / failed / cancelled`；排队中的任务也可直接转为 cancelled。手动导入在校验后以 completed 状态保存，来源明确标记 manual。完成、失败和已取消的任务不再接受取消操作。

取消先修改状态，再中断请求。适配器返回后再次检查状态，避免晚到结果把已取消任务覆盖成完成。启动恢复会把遗留 queued/running 标记为 failed，避免显示永不结束的运行状态。

## API

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/api/config` | 返回配置是否完整、模型名与限制；不返回密钥 |
| GET | `/api/tasks` | 列表元数据，不包含大段结果 |
| POST | `/api/tasks` | 创建 AI 任务或手动导入；字段 title、prompt、mode，手动模式另需 result |
| GET | `/api/tasks/:id` | 任务详情 |
| POST | `/api/tasks/:id/cancel` | 取消排队/运行任务，JSON body 为 `{}` |
| GET | `/api/tasks/:id/result` | 已完成任务的纯文本附件 |
| GET | `/api/reviews` | 评审列表，不重复返回结果快照 |
| POST | `/api/reviews` | 创建评审，保存原始任务及 A/B 结果快照 |
| GET | `/api/reviews/:id/export?format=md` | Markdown 附件；也支持 format=json |

评审 POST 字段：title、taskA、taskB；functionalVerdict / visualVerdict / overallVerdict；functionalReason / visualReason / overallReason。结论只接受 G/S/B，两份结果要求相同，三个维度各自要求 10–3000 字符依据。

返回错误形如 `{"error":{"code":"INVALID_INPUT","message":"…"}}`。常见状态：400 输入错误，403 Host/Origin 不匹配，404 未找到，409 状态或配置冲突，413 请求过大，415 内容类型不符。

## 明确未实现的能力

没有严格随机盲评、分布式队列、多人权限、富文本执行沙箱、模型自动裁判或云端数据库。自动测试中的模型适配器、本机 HTTP fixture 与子进程 fixture 仅用于确定性验证；Codex 最小真实调用另行记录，不与 fixture 结果混淆。

Codex 模式通过固定可执行文件和参数数组调用，`shell:false`；用户输入只进入 stdin。临时空目录和 `read-only` 约束与最终文本读取分离，禁用 shell/unified_exec/incremental_tools，不自动执行生成代码。取消和超时先终止并等待子进程退出，再清理已验证的本次临时目录，避免 Windows 下工作目录被占用导致清理覆盖原始错误。

## DeepSeek 适配

`AI_PROVIDER=deepseek` 固定使用官方 HTTPS 端点与独立密钥。`/api/config` 仅返回服务名、模型、思考开关及无敏感值的配置提示。专用错误码区分认证、余额、限速和服务繁忙；不回显上游原始响应。最终答案只取 `message.content`，截断与空答案标记失败。详见 [接入说明](deepseek.md)。
