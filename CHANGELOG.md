# Changelog

## 0.3.3 — 失败日志与超限兜底（已发布）

- 喜鹊 Hook 不再静默跳过：已启用且历史达到阈值却没压成时，输出一行结构化日志 `[relay-turn-compaction] skip|fallback reason=<code> model=<model> agent=<agent> assistants=<n> units=<n>`，同 reason+model+agent 60 秒内只记一次；绝不记录正文、摘要、密钥或错误响应体。`options.logFailures: false` 可关闭。低于阈值、未启用、DSH 等按 `excludeAgents`/`agents` 意图跳过的请求不记日志。
- 超限兜底：摘要源超限、摘要请求失败/超时/返回无效、摘要并发已满，或摘要配置无效（端点不安全、缺密钥等）但基础配置可用时，不再原样放行超限请求，改走本地无损 flatten（旧历史原文归档、保留尾部）；摘要配置无效时绝不向外发送历史。调用方已取消时仍直接返回、不兜底。
- Pi 兼容：assistant 的 `reasoning_content`/`reasoning`/`thinking` 字段与 tool 消息的 `name` 字段不再导致整表放弃（摘要时忽略 reasoning 内容）；未知附加字段的 Chat 纯文本历史尝试通用 flatten（保留开头 system/developer、尾部不拆工具配对）。多模态、有状态引用、未知协议仍 fail-open 透传，达阈值时记日志。
- DSH 子包未改动。

## 0.3.2 — 无损折叠模式（已发布）

- 喜鹊 Hook 新增 `mode: "flatten"` 并设为默认：旧历史折叠成一条原文归档消息，轮数降下来、内容不丢、不调用摘要模型（无降智、无额外费用）；`mode: "summary"` 保留原摘要模式。换请求头解决不了轮数上限——上游数的是单次请求携带的轮数。

## DSH 0.1.10 — summary-not-smaller 重试（已发布）

- 后端以「summary is not smaller than the shadowed content」拒绝段压缩时不再直接失败本轮：被拒后改试更大段（95 单元、保留更少）提高摘要/原文比，再逐级缩小重试；无效果段同样换尺寸重试。

## 0.3.1 — 新图标与说明（已发布）

- 换新图标（历史层叠压缩）；喜鹊说明改为先讲解决的问题（中转站轮数上限），再列支持协议。
- 说明文案中 OmniAi 站改称 **King**（站点与默认 `relayUrls` 不变，仍为 `https://sub.omniai.cc`）；DSH 子包升至 0.1.9：后端段压缩无效果时自动缩小段重试并在报错中带计数，修复 `no durable reduction was committed` 直接失败本轮的问题。

## 0.3.0 — 统一命名 relay-turn-compaction（已发布）

- npm 根包由 `xingchi-turn-compaction` 更名为 **`relay-turn-compaction`**，与 GitHub 仓库同名；喜鹊显示名改为 Relay Turn Compaction（中转站轮数压缩）。旧包停更。
- DSH 子包保留 `@juppt/dsh-turn-compaction`（npm 作用域规则）。

## 0.2.4 / DSH 0.1.7 — 四协议兼容与工具历史（已发布）

- Magpie Hook 入口新增 **Anthropic Messages**（`POST /v1/messages`）：处理 `user`/`assistant` 纯文本历史（字符串或 `text` 块），顶层 `system` 与 `tools` 原样保留，摘要合并进保留段首条 user 消息维持角色交替；`tool_use`/`tool_result` 等非文本块仍整请求透传。
- Chat Completions 与 Responses 入口的 `content` 现也接受纯文本块数组（Responses 为 `input_text`/`output_text`）。
- 摘要协议 `summaryProtocol` 三选一：`chat` / `responses` / `anthropic`，直连与喜鹊网关模式均可；Anthropic 摘要走 `/v1/messages` 并带 `x-api-key`、`anthropic-version` 头。`summaryBaseUrl` 不带 `/v1` 时自动补齐。
- DSH 子包升至 0.1.7：修复工具密集会话（回复数 ≤12 但单元超限）时 `no safe range` 拒绝发送的问题，范围选择改为单元感知。
- 喜鹊聚合多客户端时 Hook 默认跳过 DSH（`excludeAgents`），只服务 Codex/Pi/Claude 等其他客户端，避免叠加压缩；`agents` 可设客户端白名单。
- Hook 新增**工具调用历史**压缩：Chat `tool_calls`/`tool`、Responses `function_call`/`function_call_output`（含 custom 工具、reasoning 条目）、Anthropic `tool_use`/`tool_result`/`thinking`；按请求单元计数（`maxUnits` 默认 85、`retainUnits` 默认 24），切割不拆工具配对，覆盖 Codex/Pi/Claude 编程会话。
- 新增 **Gemini** 入口与摘要协议（`summaryProtocol: "gemini"`），喜鹊支持的四种协议全覆盖；凡接入喜鹊、走星驰/OmniAi 等轮数限制中转站的客户端（DSH 除外，默认跳过）均可压缩。

## 0.2.3 / DSH 0.1.6 — 用户自选模型与中转站级限制

- 明确轮数上限属于中转站账号/路由而非具体模型，也不再写死 `gpt-6.1-sol`；覆盖 `gpt-6.3-astra` 及后续模型。
- 喜鹊供应商 ID 每位用户不同且可手动更改：DSH 与 Magpie Hook 改为按 `relayUrls`（默认星驰 `https://api.xingchiapi.com`、OmniAi `https://sub.omniai.cc`）从 `~/.config/magpie/providers.json` 的供应商 endpoint URL 实时解析当前 ID（含改名前的旧 ID）。每次请求前检查文件签名并监听更新，添加、删除、手动改 ID 后下一次请求生效、无需重启；只提取 ID/URL，不保存或记录文件中的 API Key。`magpieProvidersPath` 可指定便携版等非默认路径，`autoDetectMagpieProviders: false` 可关闭。
- DSH 新增用户可配置的 `providers` / `models` 通配模式，并在配置 schema 中提供阈值默认值；`routes` 的 provider/model 也支持任意位置 `*` 通配。
- Magpie Hook 的 `models` 改为可选的用户自选通配模式；网关模式要求摘要模型属于按 URL 解析出的供应商 ID 或显式 `gatewayProvider`。
- DSH 插件名称与中英文说明改为通用“中转站轮数压缩”，不再绑定星驰或单一模型。

## 0.2.2 — 通用中转站定位与单元计数

- 仓库更名为 `relay-turn-compaction`，定位从星驰专属改为通用中转站，适配星驰、OmniAi。
- DSH 子包（0.1.3）改为按请求单元计数触发压缩：85 单元（assistant 消息 + 工具结果）或 95 次回复，保留最近 12 次回复（≤24 单元）；默认路由新增 `omniai/*`、`xingchiapi/*` 等通配。

## 0.2.1 — npm 包名更正

- 根 npm 包更名为 `xingchi-turn-compaction`，与仓库及项目主题一致；Magpie 安装 spec 随之调整。
- `magpie-turn-compaction@0.2.0` 已作为旧包名发布；新名称使用独立 npm 包和版本号。

## 0.2.0 — Responses 与喜鹊网关支持

- 增加 OpenAI Responses 无状态纯文本历史压缩，以及 Chat/Responses 摘要协议配置。
- 增加本机 Magpie gateway Responses 摘要模式，要求专用、限模型 gateway key；不读取或复制供应商密钥。
- 保持默认关闭、白名单路由、未知/有状态/工具及多模态结构透传，并完善隔离宿主和回归测试。
- 不承诺绕过星驰服务端轮数限制；真实星驰长会话和生产网关端到端尚未验证。

## 0.1.3 — MagPie 中文发现元数据

- 将 MagPie GitHub 非官方发现卡片名称改为“喜鹊星驰长任务压缩”，中英文简介明确长任务、百轮历史压缩和实验边界。
- 补充 MagPie、Xingchi、long-task 等发现关键词及中文检索词；根包仍为 `magpie-turn-compaction`，不改变安装 spec。
- 不发布 npm，不声称绕过或解除星驰服务端轮数限制。

## 0.1.2 — GitHub 仓库更名

- GitHub 仓库由 `Juptu/dsh-turn-compaction` 更名为 `Juptu/xingchi-turn-compaction`，统一 MagPie 与 DSH 的项目入口说明。
- 保持 MagPie 根包名 `magpie-turn-compaction` 和既有 DSH 子包 ID `@juppt/dsh-turn-compaction` 不变，降低升级对现有安装的影响。
- 根包与 DSH 子包版本同步升至 `0.1.2`；摘要默认关闭，星驰配额与真实 >100 轮续接仍无保证。

## 0.1.1 — 名称与说明同步

- 展示名称统一为 **xingchi·API站轮数压缩**，同步 Magpie 名称/中英文简介、DSH 本地化标题及仓库说明。
- 保留实验版、默认关闭及不保证解除服务端限制的说明；压缩逻辑、默认阈值和安装标识不变。

## 0.1.0 — 公开实验版

### 新增

- 双宿主分离：根包 `magpie-turn-compaction` 提供 Magpie 请求 Hook；独立 `@juppt/dsh-turn-compaction` 子包提供 DSH 原生压缩。
- Magpie 默认关闭；显式模型白名单与直接外部 HTTPS 摘要服务配置，环境变量提供密钥，内部 25 秒截止与取消信号配合，失败原请求透传。
- Magpie 首版仅支持完整、纯字符串 Chat 历史；含工具/函数调用的历史、多模态和未知消息结构整请求透传；顶层工具声明保留不改。会话隔离的有界 TTL 内存缓存，不写回客户端历史。
- 保留 DSH 95/12 默认策略、官方 compaction 持久化和工具配对保护、明确轮数错误每步最多一次恢复，以及原有 token 压力压缩。
- 保留 DSH policy 与实际 runtime 验证；runtime 使用 `DSH_NODE_EXECUTABLE` / `DSH_INSTALL_DIR`，不含开发机器路径。
- Node.js 22/24 公开测试 CI、中文双宿主安装及隐私/费用/有损风险说明、MIT 许可证。

### 发布边界

- npm 尚未发布；GitHub `magpie-plugin` topic 为非官方发现，不代表官方推荐收录。
- 不保证解除星驰或其他上游按服务端计数的轮数限制；不保证摘要无损。
- 不自动修改现有 DSH 安装、取得登录密钥或进行公开发布。
