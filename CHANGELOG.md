# Changelog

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
- 保持 MagPie 根包名 `magpie-turn-compaction` 和既有 DSH 子包 ID `@juptu/dsh-turn-compaction` 不变，降低升级对现有安装的影响。
- 根包与 DSH 子包版本同步升至 `0.1.2`；摘要默认关闭，星驰配额与真实 >100 轮续接仍无保证。

## 0.1.1 — 名称与说明同步

- 展示名称统一为 **xingchi·API站轮数压缩**，同步 Magpie 名称/中英文简介、DSH 本地化标题及仓库说明。
- 保留实验版、默认关闭及不保证解除服务端限制的说明；压缩逻辑、默认阈值和安装标识不变。

## 0.1.0 — 公开实验版

### 新增

- 双宿主分离：根包 `magpie-turn-compaction` 提供 Magpie 请求 Hook；独立 `@juptu/dsh-turn-compaction` 子包提供 DSH 原生压缩。
- Magpie 默认关闭；显式模型白名单与直接外部 HTTPS 摘要服务配置，环境变量提供密钥，内部 25 秒截止与取消信号配合，失败原请求透传。
- Magpie 首版仅支持完整、纯字符串 Chat 历史；含工具/函数调用的历史、多模态和未知消息结构整请求透传；顶层工具声明保留不改。会话隔离的有界 TTL 内存缓存，不写回客户端历史。
- 保留 DSH 95/12 默认策略、官方 compaction 持久化和工具配对保护、明确轮数错误每步最多一次恢复，以及原有 token 压力压缩。
- 保留 DSH policy 与实际 runtime 验证；runtime 使用 `DSH_NODE_EXECUTABLE` / `DSH_INSTALL_DIR`，不含开发机器路径。
- Node.js 22/24 公开测试 CI、中文双宿主安装及隐私/费用/有损风险说明、MIT 许可证。

### 发布边界

- npm 尚未发布；GitHub `magpie-plugin` topic 为非官方发现，不代表官方推荐收录。
- 不保证解除星驰或其他上游按服务端计数的轮数限制；不保证摘要无损。
- 不自动修改现有 DSH 安装、取得登录密钥或进行公开发布。
