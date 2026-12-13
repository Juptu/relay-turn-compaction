# 中转站轮数压缩（适配星驰、King）· DSH 原生入口

`@juppt/dsh-turn-compaction` **v0.1.6 · MIT · 公开实验版**。本目录是独立 DSH bundle；仓库根目录是另一个宿主 Magpie 的请求 Hook 包，不能代替本包安装。

## 安装本子包，不是根包

npm 包 `@juppt/dsh-turn-compaction` 已发布，可在 DSH 插件市场搜索安装；也可下载或克隆 [Juptu/relay-turn-compaction](https://github.com/Juptu/relay-turn-compaction)，在 DSH 插件管理器的本地包/文件夹安装入口中选择克隆目录下的 **`dsh` 文件夹**。

声明兼容 DSH `>=0.2.2-rc.5 <0.4.0-0`；已在 DSH `0.2.2-rc.5` 的实际运行时验证。使用本地链接安装期间请勿删除或移动目录；已有本地安装不会自动被迁移或替换。避免同时启用旧本地包与本包。

## 策略：默认 85 单元触发，不改原来的工具配对与持久化路径

- 可见历史达到 **85 个请求单元**（assistant 消息 + 工具结果，上游按单元计数、≥100 拒绝）或 95 次回复时，通过 DSH 官方 compaction 引擎生成摘要，保留最近 **12 次回复及完整工具配对**（≤24 单元）。
- 轮数上限属于中转站，不属于具体模型；喜鹊供应商 ID 每位用户不同且可手动更改，不能写死。插件按 `relayUrls`（默认星驰 `https://api.xingchiapi.com`、King `https://ai.chatflowsai.com`）读取 `~/.config/magpie/providers.json`（或 `XDG_CONFIG_HOME/magpie/providers.json`；便携版用 `magpieProvidersPath` 指定）中各供应商的 endpoint URL，解析当前 ID 及改名前的旧 ID，匹配其下任意模型。每次请求前检查文件签名并监听更新，添加、删除、手动改 ID 后下一次请求即生效。文件含 API Key，插件只提取 ID/URL，不保存、不记录 Key；`autoDetectMagpieProviders: false` 可关闭。直连 `xing/*`、`xingchiapi/*`、`king/*`、`chatflowsai/*` 为兜底，用户也可另配 `providers`/`models` 通配或 `routes`；阈值同样可调，保留数必须小于触发阈值。
- 遇到明确 `session_turn_limit_exceeded` 等轮数限制错误，不论路由名是否匹配，同一步最多压缩重试一次；其他错误不由本插件重试。
- 预请求压缩失败、取消或没有减少会话可见历史时，不继续发送该次过限请求；错误恢复失败时保留原错误，不静默丢历史。
- 摘要写入 DSH 会话事件/压缩记录，原始日志保留；不是 Magpie 那种只改写单次请求、内存缓存摘要的方案。
- 独立隔离组启用官方 Host `dsh-compaction-basic`（`auto: false`，摘要输出上限 `16384` token），不覆盖根服务和现有 token 压力压缩策略，不修改 DSH 安装文件。过长历史分批处理，每段摘要不超过 80 个单元。

这不是提高账号配额或关闭服务端限制；只缩短后续请求携带的历史。不保证解决中转站按服务端计数的轮数限制。摘要有损且增加调用费用；模型外发范围由 DSH 原生摘要路径和用户的模型设置决定。编程用户优先使用本入口，不建议同一路径再叠加 Magpie 压缩。

## 验证

在仓库根目录：

```sh
node --test dsh/test/policy.test.mjs
```

已安装 DSH 并设置 `DSH_NODE_EXECUTABLE`、`DSH_INSTALL_DIR` 后，Windows PowerShell：

```powershell
pwsh -File ./dsh/test/electron.ps1
```

其他平台：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" dsh/test/runtime.mjs
```

runtime 测试使用真实 Cordis、Session、projection、token meter 和 compaction 后端，只有付费 LLM 摘要传输是测试替身。验证 105 → 12 次回复、摘要事件、根 compaction 服务不受覆盖；不测试真实外部摘要服务、磁盘重启恢复或上游配额。公开 CI 只运行独立 policy 测试，不要求私有 DSH runtime。

完整双宿主说明见仓库根 [README](../README.md)。
