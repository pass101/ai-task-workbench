# 接入 DeepSeek API

本工作台提供独立的 `deepseek` 配置档，沿用任务队列、取消、文本下载与 GSB 评审流程。密钥只由本机 Node.js 服务读取，浏览器不会收集密钥，`/api/config` 不返回密钥。

## 配置

1. 到 [DeepSeek 官方平台](https://platform.deepseek.com/api_keys) 创建自己的 API key。
2. 首次配置时将 `.env.example` 复制为 `.env`；已有 `.env` 时只修改下面字段，不覆盖其他个人配置。
3. 在本机 `.env` 填写：

```dotenv
AI_PROVIDER=deepseek
DEEPSEEK_API_KEY=在本机填入自己的密钥
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_THINKING=disabled
DEEPSEEK_MAX_TOKENS=8192
AI_TIMEOUT_MS=120000
```

4. 重启 `npm start`，打开 `http://127.0.0.1:4328`，确认页面显示“DeepSeek API 已配置”，然后选择“调用模型生成”。

“已配置”仅表示本地字段完整，不代表认证已成功；第一次任务的实际结果决定密钥、网络、模型权限与额度是否可用。缺少密钥时按钮被禁用，仍可手动导入结果并评审。

## 模型与思考模式

2026-12-07 核对的官方首次调用文档列出 `deepseek-flash` 与 `deepseek-v4-pro`。本工作台默认 `deepseek-flash`；可在 `DEEPSEEK_MODEL` 修改模型名，具体可用性以官方账号与文档为准。

- `DEEPSEEK_THINKING=disabled`：显式使用非思考模式，适合先做短请求联通验证。
- `DEEPSEEK_THINKING=enabled`：显式开启思考模式；任务较慢时可将 `AI_TIMEOUT_MS` 调为 `300000`。
- `DEEPSEEK_MAX_TOKENS`：本应用允许 1–16384 的整数，默认 8192。这是工作台自身的输出预算，不代表 DeepSeek 服务的最大上下文或输出能力。

非流式请求发送至 `https://api.deepseek.com/chat/completions`。DeepSeek 专用配置固定使用官方 HTTPS 地址，**不继承** `AI_BASE_URL`、`AI_MODEL` 或 `AI_API_KEY`，避免误用另一服务的配置。需要其他兼容服务或代理网关时，使用已有 `openai` 通用配置档。

只读取最终的 `message.content`；推理字段不作为最终答案展示。返回长度截断、空内容或异常格式时，任务会标记失败，不把未完成文本伪装为完整结果。

## 常见错误

| 显示状态 | 检查方向 |
| --- | --- |
| HTTP 401 | 本机 `DEEPSEEK_API_KEY` 是否正确，修改后是否重启 |
| HTTP 402 | 官方账户余额与额度 |
| HTTP 400 / 422 | 模型名、参数与账户所支持的接口 |
| HTTP 429 | 限速或并发，等待后再提交 |
| HTTP 500 / 503 | 服务端暂时错误或繁忙 |
| 请求超时 | 网络、任务长度或思考模式；缩小任务或调整超时 |
| 输出达到长度上限 | 缩小任务或在应用允许范围内增加输出预算 |

错误提示不回显上游原始响应，也不记录密钥。取消会中断本机请求，但不代表撤销已经执行的上游生成。

## 验证范围

新增测试使用明确标注的本机 HTTP fixture 验证请求契约、最终文本、错误映射、超时、取消、配置脱敏以及完整 HTTP 任务链路。测试密钥是固定测试字符串，不是 DeepSeek 真实密钥。没有真实密钥时，不将 fixture 通过写成真实 DeepSeek 账户调用成功。

官方参考（2026-12-07 核对）：

- [首次调用 API](https://api-docs.deepseek.com/zh-cn/)
- [Chat Completions 请求与响应](https://api-docs.deepseek.com/api/create-chat-completion/)
- [错误码](https://api-docs.deepseek.com/quick_start/error_codes/)

## 本次真实调用记录

已使用测试进程内存中的密钥执行一次真实工作台任务：模型 `deepseek-flash`，状态 `completed`，最终文本 `DEEPSEEK_WORKBENCH_OK`，下载与重新加载检查通过。密钥未保存，个人默认配置未切换。本次结果只证明该短文本链路，详见 [脱敏核验记录](deepseek-live-check.json)。
