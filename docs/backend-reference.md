# 底层实现与 MAS 要素对照

> 读之前要知道：正文写于 2026-11-01 至 11-04，按当时的固定提交 `b2c9952f`。此后引擎升级过两次，现在是 `fe632f8f`（当前构建目录 `.runtime/clowder-ai-fe632f8f-5p`）。调用链、所有权和要素对照仍是这样；下面几处已经变了：「把可选插件激活移到核心调度之后」（P006）和「追问越过等待下一轮的 A2A 工作」（P004 的队列部分）以及 P004 的启动顺序与前驱消息 WATCH 在 2026-11-26 退掉；`P005`（猫猫模板）已于 2026-11-30 第 30 轮退出删除，现共保留 **5 个外置补丁**（`P001`–`P004`、`P006`）；「原始源文件入口」所列路径已按 `fe632f8f` 复核存在。每个补丁现在管什么、何时能退，以 [上游维护](upstream-maintenance.md) 的差异台账为准；每个特性与上游的关系见 [特性与上游的关系](features.md)。

本轮架构以 `upstream.lock.json` 固定的 Clowder AI 提交 `b2c9952f27d31480191ff6fd120789405c97238c` 为基线。结论：Bot 的生产执行链路现在直接使用原生运行时；过去“参考其思路、自己实现简化版”的代码已移除。并不意味着上游具备所有理论上的 MAS 算法，也不意味着 Bot UI 已覆盖原生平台的所有入口。

## 实际调用链

1. Bot 名称解析为原生 Cat ID，单聊/群聊解析为原生 Thread ID。
2. `/api/messages` 接收原文、原生引用 ID、幂等键和 `continue_current`；单聊显式指定成员，群聊由原生路由处理提及。原生准入负责追加活跃输入或排队，不强制中断。
3. 原生 InvocationQueue 持久化准入，AgentRouter 选择串行/并行与 A2A，invokeSingleCat 进入原生 Provider/CLI。
4. 原生上下文、MCP、会话链和消息生命周期继续运行；部署策略在原生 L0 编译结果上追加后台委派约束，保留原生身份、权限和缓存。Bot 不另造上下文编译器或传球循环。
5. Socket.IO 事件转发为浏览器 SSE；刷新和断线恢复读取原生历史。API 的 queued 回执只表示已准入，不表示任务已完成。

## 六类要素

| 要素 | 现在怎样复用 | Bot 差异与边界 |
| --- | --- | --- |
| 个体：角色、规划、记忆、工具 | 原生 Cat 配置与 roleTemplates；SystemPromptBuilder、ContextAssembler；原生 Agent services 与 MCP；原生会话/记忆服务 | 头像、文件夹属于 UI；没有 Bot 自研 Planner。规划水平取决于上游与选定模型。 |
| 环境与共享状态 | 原生 Thread、Redis stores、queue ledger、SQLite evidence/world、session/transcript；原生 projectPath 工作区 | 独立数据目录、端口、workspace。没有额外容器沙箱；执行权限沿用上游与 CLI。 |
| 通信 | 原生 messages、@ 提及、A2A lineage、串并行路由、回调身份和上下文组装 | HTTP/Socket.IO 是产品连接方式；当前共保留 5 个外置补丁（`P001` 成员准入、`P002` L0 后台委派、`P003` 长驻输出检查点、`P004` Task 后台控制与回调、`P006` 定时适配；`P005` 已于第 30 轮退出，明细见 [上游维护](upstream-maintenance.md)）。 |
| 组织与拓扑 | 原生 AgentRouter、route-serial、route-parallel、WorklistRegistry 及相关调度 | 群聊成员映射到 preferredCats。没有另造 Supervisor/DAG。不能据此声称所有层级、辩论、网状模式都有独立完整产品。 |
| 协调与共识 | 原生 InvocationQueue、InvocationTracker、SessionMutex、queue ledger、取消、handoff 与审批 | 原生任务协议并不等于通用多数投票/合同网/MARL 奖励算法；未宣称上游未提供的算法已实现。 |
| 治理与评估 | 原生 A2A 深度限制、超时/取消、RuntimeInteraction、ApprovalHub、会话用量、OTel 指标与现有评估代码 | Bot 面板暴露部分原生交互；未支持的卡片保持待处理或明确报错。未新增独立审批引擎或假 Token 统计。 |

原生长期记忆不是旧版的 `shared/bot/conversation` 三个数组。Bot 的“会话笔记”仅映射 `/api/memory` KV；长期检索使用原生 catalog/search/recall。默认启动日志显示 embedding 关闭，不能将它描述为已启用向量检索。会话执行名单也不是长期记忆或文件访问 ACL。

## 原始源文件入口

以下均位于 `upstream/clowder-ai/`，运行时从同一提交生成并编译：

- `packages/api/src/routes/messages.ts`：消息准入与历史读取。
- `packages/api/src/domains/cats/services/agents/routing/AgentRouter.ts`、`route-serial.ts`、`route-parallel.ts`：多 Agent 编排与移交。
- `packages/api/src/domains/cats/services/agents/invocation/InvocationQueue.ts`、`InvocationTracker.ts`：持久化任务和运行生命周期。
- `packages/api/src/domains/cats/services/context/ContextAssembler.ts`、`SystemPromptBuilder.ts`：上下文与系统提示。
- `packages/api/src/domains/cats/services/session/buildThreadMemory.ts`、`stores/redis/RedisSessionChainStore.ts`：会话记忆与会话链。
- `packages/api/src/routes/memory-search.ts`、`memory-recall-page.ts`：长期记忆查询接口。
- `packages/api/src/domains/runtime-interaction/RuntimeInteractionService.ts`、`routes/approval-hub-routes.ts`：人类交互与审批。
- `packages/mcp-server/`：原生工具服务，随 API 一起构建。

## 所有权约束

| 事实 | 唯一持有者 |
| --- | --- |
| Cat 身份、persona、Provider、账号绑定 | Clowder AI 配置/注册表 |
| 消息、任务、队列、A2A、调用状态、会话、记忆、审批、用量 | Clowder AI 原生存储 |
| 头像、文件夹、置顶、UI 活动会话引用、显示序号 | Bot presentation.json |
| API 密钥、原生账号机密 | 原生账号管理或已登录 CLI；不复制进 Bot JSON |

Bot wire types 只描述 API 数据，没有第二套领域模型。presentation 存储的严格 schema 禁止写入消息、角色和凭据。显示序号只引用原生消息；XBot `send_message_to_user` 回执明确带 `presentation_receipt`，实际工具记录仍在原生 `toolEvents`。

## 本轮验收范围

适配层单测、真实原生 HTTP/Socket.IO 契约、真实 Codex 短回复与原生 session 持久化、重建/重启保留笔记、原生入口拒绝非成员，以及选定的上游 140 项队列/会话/记忆回归。未运行上游全量数千项测试；未实测所有 CLI、所有插件、多人审批竞态和全部外部连接器。

`b2c9952f` 时期的本机运行对部分可选官方插件报初始化告警（`collective-connector` 的包契约不匹配、`personal-chrome` 初始化失败）。核心 API、Redis 和 Codex 消息链路已验证正常；不把这些插件标记为可用，也不以补丁绕过校验。2026-11-26 升级到 `fe632f8f` 并配置宿主 npm CA 证书后，带依赖插件的 `npm ci` 失败已解决，日常实例切换后仅余一条可选插件安装待完成告警，详见 [上游维护](upstream-maintenance.md#当前已知限制)。

## 轻量后台 subagent 验证（2026-11-01）

一个 Bot 仍绑定一个主 Agent；后台子任务拥有原生子执行身份，不增加独立的协调 Agent、Bot 调度器或任务数据库。部署开启 `CAT_CAFE_BOT_BACKGROUND_DELEGATION=1`，Claude 使用 `CAT_CAFE_CLAUDE_CARRIER=agent_sdk`。

```mermaid
flowchart LR
  U[原聊天中的用户] -->|普通消息 / continue_current| N[原生消息准入]
  N --> P[同一主 Agent / session]
  P -->|后台启动| A[原生 subagent A]
  P -->|追加并行任务| B[原生 subagent B]
  P -->|定向非中断消息| A
  A -->|原生完成通知| P
  B -->|原生完成通知| P
  P -->|进度 / 独立回答 / 主动回报| U
```

提示词只约束主会话：持续多步工作后台委派，短回答和有界状态读取留在主会话，不阻塞等待子任务；新消息不隐式取消；用户改变任务方向时向原子任务发消息。子任务必须自己执行，避免递归委派。缺少原生能力时明确告知，不能谎报已经后台启动或已经应用方向变更。

正式答复使用原生 `cat_cafe_post_message`，形成新的、按时间排序的原聊天消息；成功发送后不再用普通文本重复整段答复。否则同一个长驻 invocation 的多轮文本会合并进旧气泡，出现后问的问题排在答复下面。子任务带 `parent_tool_use_id` 的原始 SDK 事件保留在审计归档，不再作为主会话的文本或 idle 状态消费。

SDK 的一次 `result` 不等于整个 invocation 结束。上游已经持续消费后台通知直到原生 idle；P003 补上每轮 result 的输出检查点，刷新不足 2 秒节流窗口的尾部草稿，同时保持主会话和子任务存活。第一轮真实运行发现：进度答复已生成，但到下一次子任务事件才完整出现在历史投影，额外延迟约 28 秒。该缺陷有先失败、修复后通过的回归测试。

验收通过真实 HTTP 聊天入口执行 210 秒任务 A，询问进度，追加 75 秒任务 B，向原 A 子任务投递方向调整，再询问独立算术问题。之后不发送新输入，等待两项主动报告。除了聊天文本，还核对 raw archive 中真实后台子任务 ID、SendMessage 目标、子任务写入者、原生完成/取消统计，并检查 A 的连续心跳和进程身份。

当前验证范围是本机 Claude Code/Agent SDK、单 Bot 原聊天。其他 runtime、长达数小时的任务、进程崩溃恢复、复杂审批与高并发负载尚未完成同等验收。提示词委派仍依赖模型遵守；同一主会话仍按原生工具/模型边界接收输入，不能承诺任意时刻零延迟抢占。共享文件冲突也不会因为使用 subagent 自动消失。

最终真实验收保留为 Bot「后台旅程验收-3767663e」，证据在 `.runtime/background-journey/3767663e/evidence.json`。一个主 invocation / CLI session 启动两个后台子任务，均完成，原生统计没有失败、取消或递归委派。A 运行约 210.6 秒、209 条心跳，最大间隔 1.011 秒；B 运行约 75.6 秒、75 条心跳。两者重叠运行，A 只有一个进程身份。

| 体验 | 最终实测 |
| --- | --- |
| 原聊天问进度 | 约 10.7 秒出现新的正式回复 |
| 追加并行 B | 约 19.9 秒观察到派发确认，随后核对 B 真实起跑 |
| 调整 A | 约 13.8 秒观察到投递确认，约 34.5 秒后实际记录切换；写入来自原 A 子任务 |
| 独立问题 | 约 3.1 秒观察到回答，A/B 继续执行 |
| 完成主动回报 | 从实际完成到新消息落库：A 约 28.5 秒、B 约 21.9 秒；期间没有新用户输入 |

这些是本次模型与任务的观测值，不是时延 SLA。时间表里交互项取 HTTP 观察器时间，完成项取原生消息时间。首次验收观察器误选了旧流式气泡中的重复文字，已修正为按时间选择新回复，并独立核对六条显式 callback 消息；原失败快照也保留，没有重发任务或修改运行记录。

独立本机 Claude 审查未发现阻塞问题。当时的跟进边界是：正式回复已按时间成为新消息，但累计过程仍作为最早的一条聊天回复重复展示；后续呈现修复见下节。P003 由先失败后通过的专项回归证明，callback 旅程本身不能单独证明草稿刷新效果；2026-11-01 记录时该补丁仅覆盖单聊串行路由、群聊并行路由未补齐同样的检查点（**此句已被取代**：2026-11-02 已在 P004 中为并行路由补齐每轮输出检查点，见下文「原生 Task 与后台执行绑定」）。

## 后台对话的呈现边界（2026-11-02）

用户在「后台旅程验收-3767663e」发现，第一条猫回复包含后来才发起的 B 任务与最终报告。原生历史中，一个长期存活的 invocation 只有一条持续增长的 stream 记录，时间戳为首次创建时间；每次 `cat_cafe_post_message` 则有独立 callback 记录和实际发送时间。旧适配层给两种记录都生成了聊天发送回执，因此累计内容出现在最早气泡中。这是消息类别映射错误，不能用按正文拆分或修改时间戳来纠正。

`server/native/message-presentation.ts` 按同一成员与精确 turn 身份关联 stream/callback，在已有显式发言时将累计记录标记为 `activity`，前端以可展开的执行过程呈现。正式回复仍按原生顺序展示。单聊和群聊均携带每条消息的真实 `speaker`，避免当前选中的猫覆盖其他发送者身份。分类只作用于读取投影，不删除或改写原生记录；没有关联证据、错误和取消的回复保留普通消息呈现。当前关联限定在返回页内，跨分页时保守保留普通回复。

本次验证：常规测试 43 通过、2 个按需原生集成项跳过；构建、生产 smoke、前端完整性和上游完整性通过。浏览器检查了原验收对话的首条正式回复、默认折叠与展开内容；隔离夹具检查了单聊/群聊不同猫与已移除成员的身份，以及 SSE 更新后保留展开状态、阅读过程中不跳到底部。原验收对话 14 条原生消息的修复前后 SHA-256 完全一致，投影为 5 条用户输入、1 条执行过程、8 条正式回复，顺序保持。证据保存在 `.runtime/chat-presentation-fix/live-evidence.json`，截图为同目录的 `chat-fixed.jpg` 和 `multi-cat-verified.jpg`。本次没有重新触发真实长程模型任务，验证范围是呈现修复。

## 原生 Task 与后台执行绑定（2026-11-02）

最小原型继续使用主 Agent + Claude SDK 后台 subagent。Clowder AI 是 Task、执行、消息、球权、队列与记忆的唯一权威；Bot 只代理 HTTP、订阅事件和显示状态，不保存第二套任务账本或调度状态。

| 概念 | 权威与边界 |
| --- | --- |
| Task | 原生普通 Task，保存业务目标、ownerCatId、ownerRevision、执行引用及父 Task 引用。 |
| 球权与传球 | 复用原生消息 action、Task-backed handoff、Queue 和 custody。聊天中提及另一成员不等于完成负责人交接。 |
| 主 Agent | 接收新消息、选择负责人、原子认领、委派、检查结果及最终报告。保持原生 invocation，不另设 router Agent。 |
| 后台执行 | Task 当前一次 attempt；绑定 invocation、session、tool_use_id 与 SDK task_id。它的 completed 只是执行结果，不自动把业务 Task 标为 done。 |
| 多层委派 | 每层创建独立原生子 Task，持久化 delegatedFromTaskId，再由该层主 Agent 通过原生 A2A 委派。后台子代理不递归创建新的未绑定执行。 |

自动抢单复用原生成员画像/能力资料与路由上下文。Bot 开关启用时，现有 get_thread_cats 增加 memberProfiles，只读投影线程 preferredCats 名册对应的原生 roleDescription/teamStrengths；这些字段不代表活跃状态、授权或机器评分。由主 Agent 结合原生可路由信息判断候选，再调用 `update_task(status=doing, expectedOwnerRevision)` 原子认领。竞争失败时不启动；没有另写常驻竞价或扫描机器人。新工作适合另一成员时可直接创建以其为 owner 的 Task 并原生派发。成员白名单仍在执行入口、后台准入和交接目标处校验。画像参与判断不等于路由质量已经量化验证。

P004 为原生 Task 增加可选的后台执行字段，仍序列化在原有 Redis Task hash；内存表仅持有当前 SDK 控制句柄。宿主在 Agent 工具执行前预留 attempt；只有可信 SDK 生命周期事件才能绑定 SDK task_id 和确认终态。模型提供的 `[task:ID]` 仅是分配请求，不是权限凭据。旧 attempt、旧 ownerRevision、错误 session、来源消息撤回均不能覆盖新执行。

停止与交接规则：

- `stop` 持久化停止意图，精确停止该 Task 及其子树的执行。不会取消共享主 invocation 或无关兄弟任务；`stopping` 不表示已经停止。
- `cancel` 还记录业务撤销标志，禁止新的执行和后代准入。已完成的外部副作用不会被“撤销”按钮回滚。
- `resume` 仅解除停止/撤销标志；不自动启动新 attempt。原生记录尚无终态证明时拒绝恢复。HTTP 控制使用原生 session，Agent 回调仅能 stop/cancel 自己当前负责的 Task。
- 交接使用原生 post_message 的结构化 Task action。旧执行及已关联后代的终态确认后才释放精确 Task 引用、在负责人变化时递增 ownerRevision，并派发给接手者；不写父 invocation 的 teardown 来伪造子任务结束。
- 交接内部的停止与用户停止分别记录来源，并绑定精确的交接消息。交接成功（包括同一负责人接续）只解除本次交接的停止标志；用户后来单独停止或撤销的子任务不会被顺带恢复，原有业务 blocked 状态保持不变。交接被拒时将清理意图持久化于原生 Task，待整棵相关树的停止得到证明后，由终态回执或原生读取恢复路径清理该次交接标记；不会自动重启。
- 已认领但尚未启动后台执行的任务，由当前主 Agent 显式 update 为 todo/blocked 让出绑定，再交接。禁止为了转移一个尚未绑定的 Task 取消整个共享会话。
- 跨猫子 Task 若是独立 invocation，复用原生精确 invocation 停止；若处于共享 invocation 但缺少子执行绑定，记录未确认状态并拒绝扩大停止范围。返回 `unconfirmedTaskIds`，界面不能宣称全部已停。非 SDK 的 invocation 若同时承载子树之外的 Task，也按共享执行处理。宿主已丢失时同样明确返回未确认。
- 重启/宿主丢失先投影为 unknown。只有原生 exact provider teardown/进程所有权证明，或同一 session、SDK task 的 worker_restart 终态回执，才能解除未知状态；没有证明时保留等待，不自动重试造成重复副作用。
- 结果迟到只更新仍匹配的 attempt；取消不变成业务完成。结果必须由当前主 Agent 检查，用户新消息本身不会停止原任务。

主 Agent 可以向仍在运行的精确 subagent 投递方向调整；投递成功不代表子执行已经采纳。已结束的 SDK child 不能用 SendMessage 隐式恢复，必须建立新的受管 attempt。命令应在 child 内以前台方式完成，不能留下脱离 SDK 的后台进程。

同一主 invocation 可以同时持有树内 Task 和独立 Task。由交接消息启动的主 Agent 只能在任务确由当前 invocation 创建、仍保留精确绑定且负责人从未变化时，继续更新自己的新独立 Task；它不能因此获得任意已有 Task 的权限。停止树内任务不会停止这个独立 Task。

后台运行期间的普通用户追问继续使用原生 `continue_current`。在 Bot 开关下，它可通过现有精确 append 事务越过等待下一轮的 A2A `next_work`，不会另启主 Agent 或强制中断子执行。未来工作仍留在原生 Queue；较早的追问（包括因旧 parent 结束而 fallback 的追问）、追加失败恢复及未知目标屏障仍维持顺序，旧 parent 绑定不能送给新 parent。

原生 MCP 通过 API 宿主的 SDK MCP 代理提供，回调凭据不放进模型 CLI 环境或其 MCP 配置；子代理工具 hook 禁止使用主 Agent 的原生回调、直接 TaskStop 和递归 Agent。代理保持显式工具超时并传递取消信号与进度；连接失败后仅在下一次显式请求重连，不自动重放工具。此部署仍是同一用户、共享文件系统的可信本地运行环境，不提供对恶意 shell 的操作系统隔离，也不把子任务终态当作所有外部系统副作用的证明。

当前精确后台停止适配并验收的 provider 为 Claude Agent SDK。其他原生 Agent 可参与普通 Task/A2A；不将“本机已安装”或“已配置”视为具有相同子执行控制能力。并行群聊输出也使用原生每轮输出检查点，避免后台工作尚在运行时把短答复一直留在草稿尾部。

可重复验收入口：`npm run test:task-mcp`（真实 stdio 的进度、取消与重连）、`npm run test:task-background`（真实 Redis 另设 `BOT_TASK_TEST_REDIS_URL`，禁止默认/生产 Redis 端口）、`BOT_TASK_SDK_ACCEPTANCE=1 npm run test:task-sdk`、`BOT_TASK_HTTP_ACCEPTANCE=1 PORT=3211 BOT_RUNTIME_DATA_DIR=.runtime/task-control-data node scripts/check-task-http-journey.mjs`。真实模型验收保留独立 Bot、transcript、计时文件和证据，不清空数据。单元及契约测试覆盖竞争认领、停止前启动回执、交接、三级子树、宿主丢失、来源和身份检查；真实模型观察的结果另见维护说明。

本轮最小范围为同一原生线程中的 Task 委派树（最多十层，受原生预算限制）。跨线程批准委派仍由上游管理，但尚未接入这套后台子树控制的等价验收。多个资源的锁定、统一 gate、无人值守抢单扫描与调度质量评估留作后续；已实现的是消息驱动的画像判断、原子认领与原生派发。

真实多 Agent 验收入口为 `BOT_MULTI_AGENT_ACCEPTANCE=1 PORT=3211 BOT_RUNTIME_DATA_DIR=.runtime/task-control-data npm run test:multi-agent`，只使用隔离候选；`BOT_MULTI_PHASE=profile-tree,claim-race,handoff,tree-stop` 可选阶段，`BOT_MULTI_NEUTRAL_NAMES=1` 使用中性成员名验证画像分工。每次新运行创建独立验收文件目录与群聊，重试失败阶段须新运行，不能复用旧计时文件。原始 SDK 归档核验：`node scripts/audit-multi-agent-evidence.mjs <验收ID>`；原生 Task、消息、会话、并发认领冲突及子执行生命周期共同构成证据。

## 定时任务接入（2026-11-04）

每猫 `/xbot-api/bots/:name/routines` 通过 `server/native/schedules.ts` 对接 Clowder AI 原生 `reminder` 模板。Bot 校验时间、时区、频率和目标成员范围；原生 SQLite 保存任务与触发记录，TaskRunnerV2 负责计时、重启恢复、队列投递和审计。ProductStore 不增加计划或运行状态。

创建时绑定当前单聊和原生成员 ID，新会话不会自动迁移计划。只展示和管理目标成员匹配的动态 reminder，排除内置任务及 hold-ball。暂停/删除阻止后续触发，已投递的工作仍需按原生执行控制处理。一次任务在运行时离线期间错过时间，会按原生规则记录 `SKIP_MISSED_WINDOW`，不会补跑。`RUN_DELIVERED` 只表示已触发/入队，不代表工作完成。

P006 使用原生任务定义的确定性 ID 处理 owner 的创建重试，重试内容不同返回 409；重新读取和重试不会把已暂停的计划恢复。Bot 创建的一次任务结束/错过后，原生定义保留为 disabled，并保留绑定线程的 ledger；过期任务原生恢复接口也拒绝重新执行。其他原生一次任务仍沿用原行为。原生列表增加能力标志，Bot 连接旧构建会明确返回 503，避免误显示为可用的空列表。接口、状态及输入格式见 [schedules-api.md](schedules-api.md)。

升级后需按维护流程重新准备和启动运行时：新构建目录为 `.runtime/clowder-ai-schedules`，数据目录保持原配置。不得同时启动两个进程占用同一数据目录。独立工作树的验收使用独立数据及端口，不自动切换现有部署。

全链路验收发现可选插件激活会拖住统一调度器启动，尽管 HTTP 已监听。2026-11-04 曾由 P006 在 Bot 开关启用时把可选插件激活移到核心调度和退出处理器就绪之后（该启动顺序改动已于 2026-11-26 随 `fe632f8f` 升级退掉，因上游已将其移出启动路径）；列表仍显式投影 `botSchedulerReady`，尚未启动时不显示有效启用，创建请求返回 503。没有用 HTTP 可访问性推断调度就绪。

真实 Codex 验收同时发现 hidden system History 不会自动进入模型上下文。Bot reminder 因此复用原生 `deliverVisibleWithPrivateInput`，在同一准入事务里保存可见触发记录并投递完整任务正文；不修改全局消息可见性或 owner 权限。修复后的真实定时调用已返回正文中的随机验收标记。
