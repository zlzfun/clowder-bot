# 聊天体验适配契约

更新日期：2026-11-30（首批实现于 2026-11-05；当前引擎基线固定版本 `fe632f8f`）。复用附件分支 `1893f70c` 的 Bot 文件适配和前端，未导入该分支的 `0006-task-assignment-history.patch` 与 `0007-default-file-policy.patch`（与本仓库定时补丁 P006 `patches/0006-bot-schedules.patch` 不是同一补丁），也不修改启动策略。初始验证范围见[实施记录](history/chat-files-collaboration-memory.md#首批实施)。

## 文件

沿用 `GET <scope>/files`、消息 `attachments`、`GET /xbot-api/files/:id/download|preview|image`。`<scope>` 为 `/xbot-api/bots/:name` 或 `/xbot-api/groups/:id`。

- 原有快照字段与上传协议不变。原生消息中的 file 内容块、rich file 块会投影到 `attachments`，正文为空时仍保留消息；不改写原生消息。
- 新原生文件视图：`{id,threadId,name,kind:'attachment'|'deliverable',mime,size:number|null,createdAt,sourceMessageId,nativeSource:true,availability:'available'|'unavailable',unavailableReason?}`。ID 不保证 UUID，前端按旧规则 encode 后构造 `/xbot-api/files/:id/...`，不使用来源 URL。
- `size:null` 表示未提供大小，不能写成 0 B。`availability:unavailable` 时显示原因并禁用预览／下载；不请求不可用图片。原生文件没有 Bot 快照的固定摘要承诺，不称为已保存快照。
- 首批原生字节读取只支持原生发布的 `/uploads/` 文件。每次下载重新核对来源消息及具体文件块、所属会话；其他来源保留卡片，明确暂不能下载。预览继续只显示受限文本／图片，不执行 HTML、SVG 或脚本。
- 文件列表另含 `nativeReadStatus:'ready'|'unavailable'`、`nativeError?`。原生成果目录读取失败时保留已有快照，并显示可重试的局部失败，不伪装完整空列表。

## 协作与已读

`GET <scope>/activity` 返回：

```ts
{
  threadId: string;
  readStatus: 'ready' | 'partial' | 'unavailable';
  items: Array<{
    id: string; kind: 'approval'|'failure'|'running'|'queued'|'task';
    label: string; threadId: string; catId?: string; catName?: string;
    messageId?: string; taskId?: string; proposalId?: string;
  }>;
  counts: {approval:number;failure:number;running:number;queued:number;task:number};
  unread: number | null; // null 为消息读取失败；数字是当前返回页的下限
  unreadHasMore: boolean;
  latestMessageId: string | null; // 最新可见的非草稿猫回复；不是已读证明
  // 这个会话里最新说出的一句，供会话列表显示与按时间排序；没有或读不到时为 null
  last: {messageId:string; time:string; from:'owner'|'cat'; catId?:string; catName?:string; text:string; firstLine?:string; files:number} | null;
  errors: Array<{source:string;message:string}>;
  warmth?: 'warm' | 'expired'; // 单聊在 readStatus='ready' 且当前无运行／排队任务时，由原生活跃会话的 cacheWarmth.status 投影；unknown 或读取失败时省略
}
```

- items 是原生事实投影，按待确认、失败、运行、排队、未完成任务排序。没有证据不造状态；`readStatus` 非 ready 时不能推断空闲／全部完成。
- 单聊会顺带只读查询原生 `GET /api/threads/:threadId/sessions?catId=…` 的活跃会话 `cacheWarmth.status`（F338）：仅当 `readStatus === 'ready'` 且无正在运行或排队的任务时投影 `warmth: 'warm' | 'expired'`；查询失败或原生返回 `unknown` 时静默省略，不计入 `errors` 也不影响 `readStatus`。前端只在状态为 `expired` 且当前对话空闲（无待处理项、未读或局部失败）时显示轻声提示（「隔了一阵，下一句可能慢一点」），不出现缓存、会话、模型或计费术语。
- `last` 取当前返回页里最新的一条：用户消息（应用代发的开场邀请除外，回执未到时按该会话里的邀请原文识别）或可见的猫回复（草稿、处理中、已停止、被显式发言取代的执行记录都不算；显示文字为空且没有文件的也不算，例如带署名的 `SILENT` 或只有署名的一行；同一页折叠成表情回应的回复保留在 `last` 中以便列表预览，但不再计入 `unread` 与 `latestMessageId`）。`text` 是去掉署名、压成一行、最多 140 字的显示文字（供侧栏预览）；`text` 非空时同时附带 `firstLine`（去掉署名与 Markdown 记号后的第一个非空可见行，最多 140 字，供桌面通知正文提取真正的首行）；只交付文件的回复 `text` 为空、`files` 为文件数，由前端措辞。它只是同一次原生消息读取的另一种投影，不另存。
- 审批只投影原生 `resolution:open` 且有当前会话的真实卡片坐标；`messageId` 用于定位。一个 Task 的 doing／blocked 与 invocation running 分开，不凭 Task 推断执行。
- 现有 `GET /xbot-api/bots/status`（另支持 `/xbot-api/status`）的 bot 项保留旧字段，增加 `thread_id`、`activity`；同时返回 `groups:[{id,thread_id,activity}]`。有当前待审批时 state 为 awaiting；读取不全且没有已证实执行时为 unknown；其他保持 running／queued／idle。仅新消息影响 unread，审批数量独立保留。
- `POST <scope>/read {expectedThreadId,messageId}` 确认用户实际看到的回复（不限 `latestMessageId`，只单调前进），返回 `{threadId,readMessageId}`；会话变化返回 409，不能确认不属于该会话的消息。GET 不会标已读，后台轮询、隐藏页面、浏览旧消息不能确认最新回复。前端在页面可见、当前会话、最新回复在视野内时直接确认它；当最新回复还没画出或还在视野下方时，改而确认视野里已看到的最新一条猫回复（并在确认非最新一条后重新读取 `/activity` 刷新剩余未读，不在侧栏提前清零），且防旧请求串会话。
- 源码中的 legacy bot.lastReadMessageId 保留，不迁移成可信已读事实；新读位置按 thread 保存在 `readCursors` 中，只存展示游标，不持久化第二份任务或消息内容。2026-11-30 在固定上游 `fe632f8f` 隔离运行时实测原生已读（`PATCH /api/threads/:id/read {upToMessageId}` + `GET /api/threads` 的 `unreadCount`）：写入本身按 `clowder-bot-owner` 单调持久化并能跨 200 条分页统计（实测 205 条），但原生读侧存在三项硬缺口而暂不能替换 `readCursors`：① 无已读游标的新对话或历史对话一律返回 `unreadCount: 0`（且 `PATCH /read` 无法在首条持久消息前锚定）；② 原生 `unreadCount` 把进行中的 `queued` 流式回复（`PATCH /read` 同步拒绝确认它）、`SILENT`、被显式发言取代的 `stream` 执行行、系统/连接器回执以及猫表情回应都计入未读，导致清不掉的假未读；③ `GET /api/threads` 与 `GET /api/threads/:id` 均不返回 `lastReadMessageId`（`GET /api/threads/:id` 也不含 `unreadCount`），适配层无法对页内消息按可见回复与未读失败项过滤。待上游补齐后再整体迁移。
- 页面打开且在设置中开启「桌面通知」时提供浏览器桌面通知（其他对话的新猫回复或待确认项，不重复提醒）；没有页面关闭后的服务工作线程推送或手机推送。任务的停止、撤销、恢复和传球沿用历史外置补丁 P004（`patches/0004-task-background-control.patch`，开关 `CAT_CAFE_BOT_TASK_CONTROL=1`），未因聊天体验再新增其他运行时补丁。

## 回复与表情回应

2026-11-13。对某一条消息回复，或回一个表情。上游依据（固定版本 `fe632f8f`，未打补丁）：

- 回复是原生能力。`POST /api/messages` 收 `replyTo`（同一会话、未删除、已发布的消息；不合格时原生**不报错、悄悄去掉**），猫在上下文里看到 `[↩ 原作者: 前 60 字]`；猫的回复由原生自动指向触发它的那条消息。原生的路由只看 mentions，不看 `replyTo`。
- 表情回应原生**没有**：普通对话的消息没有这个字段，没有读写接口，猫读不到，也没有给猫用的工具（只有多人频道 F290 有一套只记人的回应，服务端在仓库之外）。真正的回应（可取消、一人一个、不必叫醒猫、猫边做边回应）登记为上游需求，见[特性与上游的关系](features.md)。
- 在那之前，这里的回应是一条**普通的原生消息**：只有一个表情、别无他物，并且引用别人说的一句话。它由原生照常保存、照常送到猫那里、照常叫醒猫；适配层只决定怎么画它。没有新的存储、接口或状态。

### 消息行

`GET /xbot-api/bots/:name/transcript` 与 `GET /xbot-api/groups/:id` 的行：

- **页面要声明自己会画回应**：两个读取接口带查询参数 `reactions=1`（可与 `before` 并存）时，服务端才把回应折叠进 `reactions`；不带时每条消息照旧各自成行，一个回应就是一条带引用的普通消息。这样一个在升级之前就打开着的页面（它不认识 `reactions`）不会看不到猫只回一个表情的答复。下面关于 `reactions` 和不成行的规则，都以带了这个参数为前提。
- 群聊的行现在和单聊一样带 `seq`（这一行在这个会话里的编号，同一条消息每次读到都是同一个）和 `reply_to`（它引用的那一行的 `seq`，没有为 0）。何时带引用与单聊同一口径（见[回复的实时呈现](chat-live-api.md)「会话行」）：紧跟在所回答的消息下面不重复引用，中间隔了别的才引用；用户自己引用的总是带。群聊行原有的字段不变（`follows` 仍是消息 `id`）。
- 行可以带 `reactions`，按发出的先后：

  ```ts
  reactions?: Array<
    | { id: string; seq: number; reply_to_id: string; emoji: string; time: string; mine: true }                                   // 你回的
    | { id: string; seq: number; reply_to_id: string; emoji: string; time: string; mine: false; name: string; native_cat_id?: string } // 某只猫回的
  >
  ```

  `id` 是这个回应本身那条原生消息的 ID，`seq` 是它在这个会话里的编号（与行的 `seq` 同一套，不与任何一行重复），`reply_to_id` 是它按原生记录所回答的那条消息的 ID（它所在的这一行，或这一行上更早的一个回应——猫对你的回应再回一个表情时），`emoji` 是规范化后的一个表情（「❤」补成「❤️」），`name` 是猫的名字。
- 被画成回应的消息**不再单独成行**（猫的那条连同它的送达回执行一起不出现）。判定只看原生记录，每次读取现算：
  - 这条消息是用户的，或某只猫的普通回复（不是执行过程、提醒、回执、拒绝说明）；显示文字（去掉署名之后）恰好是一个表情；没有文件、卡片；已经写完（进行中、已停止、失败、被打断的都不算）。
  - 它的原生 `replyTo` 指向**这一页上**的一行，而且那一行是别人说的：用户回应猫的话，猫回应用户的话，一只猫也可以回应另一只猫的话。引用自己的话再配一个表情，仍是一条普通的引用消息。
  - 对一个回应再回一个表情（你点了 👍，猫回一个 🐾），并到同一行上，哪怕那一行是这只猫自己的话。
  - 所指的消息不在这一页（在更早的一页，或已不存在）：它就是一条带引用的普通消息，照原样成行。往前翻页不会把后面一页的回应补画到前面一页的行上。
- 回答某个回应的回复（你对「这样可以吗？」点了 👍，猫接着说）：`reply_to` 指向回应所在的那一行；紧挨在那一行下面时为 0。原生 `replyTo` 不变（行里的 `native.replyTo` 仍是那条回应消息的 ID，它不是一行）。
- `follows`（猫在写的时候你又说的话）只在成行的消息里取：写的时候你发的是一个回应，它画在它所回应的那一行上，回复不挪到它下面；先说了一句话又发了一个回应，回复站在那句话下面。
- 所以一条消息的 ID 或编号可能不属于任何一行，而在某一行的 `reactions[]` 里（`id`、`seq`）。按消息找行的地方要认这一点：
  - 同一页上，服务端已经把 `reply_to` 指到回应所在的那一行。跨页时（回应和回答它的回复分在两页）`reply_to` 的数字可能是一个回应的 `seq`：它指的是带着这个回应的那一行。
  - 同一页上折叠进 `reactions[]` 的猫表情回应（`mine: false`）：不再计入 `unread`（「N 条新回复」）与 `latestMessageId`，以免猫给某条消息回一个表情就被算成待看新回复；`last`、搜索与 `POST <scope>/read` 仍保留对它的兼容识别。所指消息不在当前页而按普通引用消息成行时，照常计入未读回复。已读仍是累计高水位：确认一条较新的回复后，早先折叠的表情回应一并视为已看；若在旧版页面上提交了回应 `id` 给 `POST <scope>/read`，页面规则仍要求其所在行和最新成行回复都在视野里或已看过，以免停在上方误标下方未读。
  - 搜索命中一个回应时，`messageId` 是回应消息的 ID，应当落到带着它的那一行。

### 发送

不新增接口，仍是 `POST <scope>/messages {text, reply_to?, expectedThreadId?, idempotencyKey?, attachments?}`，应答不变（单聊是 SSE 的 `queued` 事件，群聊是 202 JSON；都带原生的 `userMessageId`）。

- 群聊现在也可以带 `reply_to`（那一行的 `seq`）。
- **群里回复某只猫的话，这句话就发给它**：`reply_to` 指向一只猫的消息、文字里没有点别人的名时，适配层给原生带上 `mentions: [那只猫]`。原生的显式 mentions 会取代它从文字里读出的点名，所以「文字里有没有点名」不由适配层猜，而是问引擎自己：发送前调用原生只读的 `POST /api/routing/preview {scope:'thread', threadId, content}`（未打补丁的上游接口，与受理消息走同一条解析路径）。它回答的理由是「按历史或成员兜底」（`previous_user_mentions`、`recent_replier`、`preferred_cat`、`default_cat`、`available_participant`，或 `thread_policy` 且 `baseKind` 是这几种）时才带上那只猫；理由是这句话里点了名（`current_message_mentions`，包括 `@名字`、「艾特 名字」「at 名字」）、要所有成员一起答（`#ideate`）、值班猫，或任何这里不认识的理由，都不带，由引擎照常决定；预览说它在这句话里遇到了点名、但那只猫现在不能运行而被跳过（`unavailableTargets` 非空）时也不带，那句话点了名，之后怎么办由引擎决定。邮箱、代码里的 `@` 不算点名，不影响。
  - 被引用的话往前找到为止（最新一页没有就按 `before` 游标往前读），不因为它不在最新一页就改由别的猫回答。会话里已经找不到这条消息：400「引用的消息不存在，请刷新对话」（原生遇到这种引用会不声不响地去掉）。
  - 那只猫已经不在这个群里（而文字里又没有点别的猫）：**不发送**，409，`code: "reply_cat_left"`，`error` 是可以直接显示的一句话（「「××」已经不在这个群里，这句话没有发出去。想问群里的猫猫，可以 @ 它再发。」）。回应它的话同样被拒绝，所以界面不在已离群的猫的话上给表情。
  - 引用的是用户自己的话：不带，由引擎照常决定谁来回答。
  - 同一个会话里同一个 `idempotencyKey` 重发（回执丢了）或同时发了两次，沿用第一次定下的收件人，不再重新判断：原生只在收件人相同时才重放一次受理，而两次之间群成员或猫能否运行可能变了。按「会话 + 键 + 引用的消息 + 文字」记，别的群用了同一个键互不影响，同一个键换了引用或文字也不算同一次请求；被拒绝或读取失败的那次不记。这是进程内的请求记账，不落盘（Bot 进程重启后重发会重新判断）。
  - 预览或读取失败则发送失败，不会在不知道发给谁的情况下发出去。单聊不变，始终发给这只猫，也不做这些读取。
- **回应就是这样一次发送**：`{text: "👍", reply_to: <猫那句话的 seq>, expectedThreadId, idempotencyKey}`。界面给出的五个是 👍 ❤️ 🎉 👀 🐾（与上游多人频道 `COLLECTIVE_REACTION_EMOJIS` 相同），只在猫的话上给。发出之后它是一条已送达的消息：**不能取消，也不能更换**，再点另一个是又发一条；猫会被叫醒并回应（接着做、回一句话，或只回一个表情）。应答里的 `userMessageId` 就是之后读到的 `reactions[].id`。
- 失败与一次普通发送相同（409 对话已变化、400 引用的消息不存在等），没有发出去就不能显示成已回应。

### 猫只回一个表情

每只猫的默认说话方式（`chatManner`，`server/native/chat-pack.ts`，引擎的 Pack 默认行为，没有开关）加了一句：「对方只是道谢、道别，或只回了一个表情，而你没有别的要说、也没有要接着做的事时，只回一个表情就够了，不必写字。」这样的回复按上面的规则画在你那句话上。这句话在猫的下一段会话开始时（或上下文被压缩之后）才到它那里。猫可以用任何一个表情，不限于那五个。

### 预览

`npm run preview:fixture`：发「谢谢」「晚安」「再见」得到只有一个表情的回复；对猫的一句问话（如发「确认一下」得到的「要我现在开始吗？」）回一个表情，猫接着做；对别的话回一个表情，猫也回一个表情。群里回复某只猫的话由那只猫回答。

## 卡片、清单与选项

猫用引擎的 `create-rich-block` 工具发出的内容存在原生消息的 `extra.rich.blocks` 里（结构见固定上游 `packages/shared/src/types/rich.ts`）。此前适配层只投影其中的文件，其他种类在聊天里直接消失；只有卡片、没有文字的回复连一行都不剩。

单聊与群聊的消息行现在带 `blocks`（有可画的块时）和 `blocks_hidden`（有画不了的块时的个数）：

```ts
type ChatBlock =
  | {id; kind:'card'; title; body?; tone?:'info'|'success'|'warning'|'danger'; fields?:{label,value}[];
     approval?:{id; kind:'preference'|'profile'|'person'|'schedule'|'question'|'other'; title; body?; state?:'approved'|'rejected'|'closed'; selected?:string[]}}
  | {id; kind:'checklist'; title?; items:{id,text,checked}[]}
  | {id; kind:'choices'; mode:'single'|'multiple'|'confirm'; layout?:'grid'; title?; description?; options:{id,label,emoji?,description?,custom?:true,customPlaceholder?:string,action?:{kind:'callback'}}[];
     max?; template?; answered:boolean; selected:string[]}
  | {id; kind:'diff'; file; diff}
  | {id; kind:'gallery'; title?; items:{url,alt?,caption?}[]}
  | {id; kind:'audio'; url?; title?; text?; durationSec?; speaker?};
```

- `card.approval.state` 只认同一个提议、同一个来源（`producerId`）的回执；回执写明了卡片所在消息时，还要是这条消息。对不上的回执不改变任何卡片。F306 运行交互（`runtime_interaction` 与 `conversation_decision`）同时从原生 `GET /api/runtime-interactions/:id` 读取状态与公开选中的选项（`selected`），即使在 `cancelled`/`expired` 等不发回执消息的终态下也能准确收口；用 `?before=` 翻看更早一页且页内没有回执时，同时查 `/api/approval-hub/settled` 补齐状态。
- `card.approval` 自带这件事的日常说法：`kind`、`title`（不带主语，如「想设一个定时」，前面接说话的猫名）和 `body`（如「每周五写周报 · 每周五 17:00（Asia/Singapore）」）。它从原生卡片本身读出（来源 `producerId`、标题冒号后的名字、`Trigger` 字段里的 JSON），所以请求答完、不再出现在下一节的列表里之后，卡片仍然说得出当时问的是什么。带这种卡片的消息，原生自己的正文（「请求批准创建定时任务「…」」「提议捕捉品味信号：…」）是写给原生网页的：会话列表的预览 `activity.last.text` 和搜索摘要改用「`title`：`body`」这一行。
- `card.approval.id` 是原生提议的 ID：这张卡是一条「等你确认的事」，与下一节 `approvals[].id` 对应，前端在这里画确认卡而不是原生卡片的原文。用户回答之后，原生会往会话里发一条回执（来自 approval hub 的 connector 消息，原话是「审批结果：品味提案 proposal_… 已批准。」）：回执和卡片在同一页时，`card.approval.state` 是 `approved`／`rejected`／`closed`；这时卡片自己写着结果（「已记住这个偏好 · …」），回执这一行不再出现在返回的消息里（2026-11-13 起：同一件事不说两遍）。卡片不在这一页（在更早的一页），或卡片在折叠的执行过程里时，回执是结果唯一的说法，这一行照旧返回，文字是聊天里的说法（「已记住这个偏好。」「定时没有改动。」等，带 `notice: true`，并附 `receipt: {proposalId, producerId, state, cardMessageId?}` 供前端核对所属卡片并更新已保留在内存里的早先页卡片）。两种情况原生记录都不变。没有 `state` 的卡片是否还在等待，以下一节的列表为准。
- `choices` 对应原生的 interactive 块。`interactiveType === 'card-grid'` 投影为 `mode: 'single', layout: 'grid'`。普通选项沿用原生网页的做法：把选择写成一句普通的聊天消息发出去（措辞规则见上游 `InteractiveBlock.tsx` 的 `buildSelectionMessage`：有 `template` 时把 `{selection}` 换成所选项，否则「我选了：…」，confirm 是「确认／取消」），再用 `POST <scope>/messages/:messageId/blocks/:blockId/answer {selectedIds, expectedThreadId}` 记到原生块上（转发 `PATCH /api/messages/:id/block-state`，`disabled: true`）。两步各自成败：消息已发出但记录失败时，选项仍可再点，不把它显示成已作答。
  - 措辞的细节（与上游一致）：所选项写成「emoji 标签」（有 emoji 时），多个用「, 」连接；选了自定义输入并填了字时是「所选项：填的字」或只有填的字，有标题时后面加「（标题）」；confirm 是「确认」或「取消」，有标题时加「 — 标题」。
  - `confirm` 的 `options` 固定是两个，顺序为确认、取消，取法与原生网页相同：有 `__confirm__` 用它，否则第一个选项是确认；另一个选项是取消，没有声明时是 `{id:'__cancel__', label:'取消'}`。
  - 记录前检查选择是否合法，因为原生的 block-state 接口照单全收并且一写就永久关闭这个块：单选和 confirm 恰好一项，多选一到 `max` 项，不能重复，必须是这个块里的选项（400）；已经作答过的块返回 409。
  - 带直接动作的选项（上游 F155：`option.action`，`type: 'callback'`）：仅当单选或确认块内所有带 `action` 的选项均属于安全白名单（`/api/frustration-issues/:issueId/confirm`、`/api/frustration-issues/:issueId/skip`、`/api/auto-dream/life-settings/decision`、`/api/guide-actions/cancel`）时才投影 `action: { kind: 'callback' }`（不向客户端暴露原始 `endpoint`/`payload`）；任一选项不在白名单内（如 `/api/guide-actions/start` 或外部 URL）或出现在 `multi-select` 中时整块继续计入 `blocks_hidden`。点击后调用 `POST <scope>/messages/:messageId/blocks/:blockId/action {optionId, customInput?, expectedThreadId}`，由服务端从原生消息记录读取真实 `endpoint` 与 `payload` 转发原生后再写 `block-state`（`disabled: true, selectedIds: [optionId]`）；已回答的块返回 409（`code: 'already_answered'`），若回调已生效但写 `block-state` 失败，返回顶层 `{error, code: 'callback_applied_state_failed', callbackApplied: true, answered: false}`（502）而不伪装成已完成。
- `gallery` 对应原生 `media_gallery` 块，`audio` 对应原生 `audio` 块。仅放行 `https://`、经过校验的原生 `/uploads/...` 路径，或音频块中上游 TTS 合成的 `/api/tts/audio/<64位hex>.(wav|mp3)` 路径，拒绝 `javascript:`、`data:`、`file:`、`http://`、路径穿越及 `.svg`/`.html` 等可执行类型；本地 `/uploads/...` 媒体与 `/api/tts/audio/...` 音频在对话读取时统一投影为 `/xbot-api/media/:id`（携带重新核对线程权限与来源消息的 locator token），由 `GET /xbot-api/media/:id` 读取原生字节并附带 `Content-Security-Policy: "default-src 'none'; sandbox"` 与 `X-Content-Type-Options: nosniff` 返回（图集仅接受经魔数核验的 PNG/JPEG/GIF/WebP，音频仅接受 `.mp3`/`.wav`/`.ogg`/`.m4a`/`.webm`/`.aac`）。
- `diff` 只给文件名和差异正文。`html_widget` 与未知块仍不执行不渲染，继续计入 `blocks_hidden`，前端要说明「还有 N 项暂时无法显示」，不能当作没有。文件块仍走原有的文件投影。
- 重启／睡眠接续的系统提示（`source.connector === 'restart-recovery'`）在保留既有 `notice: true` 与文案（「刚才中断了，接着做。」「电脑睡着时中断了，接着做。」）的同时附带 `continuation: 'restart' | 'sleep'`，供聊天行以轻图标与软底区分展示。
- 只有块、没有文字的回复现在也是一行，计入未读和 `last`（`last.text` 取第一块的标题或媒体摘要）。

## 等你确认的事

猫提出需要用户点头的事（记住一个偏好、设一个定时……）时，原生会在会话里发一条带确认卡片的消息，并把它登记在 Approval Hub。此前聊天里只有「等你确认」一行，「去确认」要打开运行面板。适配层现在把它读成聊天里能直接回答的卡片；请求本身、它的生命周期和生效过程仍然全在原生。

`GET /xbot-api/<bots|groups>/:chat/approvals[?ids=id1,id2]` → `{threadId, approvals[], settled?[]}`，只含原生 `resolution: open`（以及当前对话消息中待回答的 F306 运行交互：`question`、`approval`、`elicitation`、`conversation_decision`）且卡片锚定在这个会话里的请求，按创建时间排列；传入 `?ids=` 时，对其中已在原生结束的请求额外返回 `settled: [{id, state, selected?}]`，让跨页保留的卡片不因回执不在同页而停在「已提交」：

```ts
{
  id: string;            // 原生 proposalId / interactionId
  kind: 'preference'|'profile'|'person'|'schedule'|'question'|'other';
  title: string;         // 「快手想记住你的一个偏好」
  body: string;          // 要记住的内容 / 「喝水提醒 · 每天 09:00（Asia/Shanghai）」
  quote?: string;        // 引出这件事的那句原话（原生提供时）
  catId?: string; catName?: string;
  messageId: string;     // 承载原生卡片的那条消息，前端在它的位置画这张卡
  createdAt?: number; expiresAt?: number;
  state: 'open';
  approve: {label: string} | null;   // null：不能在聊天里同意
  reject: {label: string} | null;
  note?: string;         // 不能在这里处理时说明去哪里
  runtime?:              // F306 可直接在聊天里回答的交互详情
    | {kind:'question'; revision:number; canReject:true; questions:{id,header,question,options?:{label,description?}[],multiSelect?,isOther?,isSecret?,allowUnanswered?}[]}
    | {kind:'approval'; revision:number; decisions:{id,label,description?,outcome:'accept'|'decline'|'cancel'}[]}
    | {kind:'elicitation'; revision:number; mode:'url'; message:string; url:string; decisions:{id,label,description?,outcome:'accept'|'decline'|'cancel'}[]}
    | {kind:'elicitation'; revision:number; mode:'form'; message:string; fields:{id,type,title?,description?,default?,enum?,minimum?,maximum?,minLength?,maxLength?,required}[]; decisions:{id,label,description?,outcome:'accept'|'decline'|'cancel'}[]}
    | {kind:'conversation'; revision:number; mode:'single'|'multiple'|'confirm'; options:{id,label,emoji?,description?,custom?}[]; max?; allowText:boolean}; // confirm 可含 1 或 2 个原生选项
}
```

- 措辞按原生登记的来源生成：F221 偏好、F231 资料、F276 人物、F139 定时（触发时间由原生 trigger 读成「每天 09:00」「每周一、周三 18:30」「每 2 小时」；认不出的 cron 原样给出）、F306 运行交互，其余用通用说法。原生摘要里的英文前缀（`Taste […]:`、`Create schedule:`）不出现在正文里。
- 能否在这里同意取决于原生：`inlineApprovable` 且 `decisionMode: 'approve-reject'`，并且 Hub manifest 给出的 `decisionEndpointBase` 属于 Bot 允许到达的那组提议决定接口；F306 运行交互（`question`、`approval`、`elicitation`、`conversation_decision`）则由适配层从原生 `/api/runtime-interactions/:id` 读取完整规格并校验，极少数不能安全内联渲染的子类型仍保持 `approve: null, reject: null, note: '这一项要在运行面板里回答'`。资料更新（F231）原生要求先核对差异，这里只能「不用」。
- `POST …/approvals/:id {decision?: 'approve'|'reject', response?, expectedRevision?, operationId?, expectedThreadId}` 先重新读取 Hub 或 `/api/runtime-interactions/:id`，确认这件事仍然开着、属于这个会话，再把用户的回答发给原生接口（F306 携带服务端读出的真实 `cardRef`、`expectedRevision` 与 `operationId`）。返回 `{id, decision, settled, state?, selected?, summary?}`：`settled` 是事后重读原生状态的结果，`true` 表示原生已确认终态，`false` 表示已受理但原生还在处理，`null` 表示没能确认。不属于这个会话或已经处理过的 404，版本冲突或不能在这里处理 409，F306 回答不合法 400。
- 原生没能落实时返回原状态码和「这一步没有成功，还没有生效」，原生给出的原因保留在 `native` 里；这件事继续显示为等待确认。读取不会触发任何决定，没有自动同意。

偏好提议（F221）能否落实取决于部署：原生把偏好存在「构建所在 Git 仓库里检出了 `main` 的工作树」中。2026-11-11 起 `runtime:prepare` 按这个要求建构建目录（见 [维护说明](upstream-maintenance.md)「偏好仓库」），在隔离运行时上实测同意后 `settled: true`、`/xbot-api/memory/taste` 读到该条。还没按新布局重建的实例上，同意会失败并返回 `Vignette write failed`，聊天里如实显示「没有成功」；公开（非敏感）偏好需要 `origin`，没有配置时同样如实失败。

## 长期记忆

`GET /xbot-api/memory/profile|taste`（转接原生 `GET /api/memory/profile` 与 `GET /api/memory/taste`）：

```ts
{
  kind: 'profile'|'taste'; readStatus: 'ready'|'partial'|'unavailable';
  entries: Array<{
    id:string; title:string; content:string; revision:string;
    status:'active'|'retired'|'unknown'; pendingCount:number; updatedAt?:string|number;
    // 仅 kind === 'taste' 时投影原生结构化可编辑字段与待确认候选：
    takeaway?: string | null;
    scene?: string;
    quotes?: string[];
    candidate?: { revision: string; takeaway: string };
  }>;
}
```

`POST /xbot-api/memory/:kind/:id/actions`（`kind: 'profile' | 'taste'`，转接原生 F321 `POST /api/memory/:kind/:id/actions`）：

- 请求体（严格校验；`expectedRevision` 须为 `sha256:<64 hex>`；`requestId` 可选，须 32–200 位安全标识，未传时由适配层生成 `bot-mem-` 前缀 40 位幂等键，前端同一修改尝试固定传入以支持安全重试）：
  - `kind === 'profile'`：
    - `{ action: 'replace_content', expectedRevision, requestId?, content }`（`content` 去除首尾空白后 1–20000 字；`capsule` 在原生还有 300 非空白字符上限，超出由原生返回 `400 invalid_content`）
    - `{ action: 'hard_forget', expectedRevision, requestId?, confirmed: true }`
  - `kind === 'taste'`：
    - `{ action: 'correct', expectedRevision, requestId?, patch: { takeaway?: string | null, scene?: string } }`（至少修改一项；`takeaway` 1–500 字或 `null`，`scene` 1–8000 字；`quotes` 为原话，不在本入口改写）
    - `{ action: 'confirm_takeaway', expectedRevision, requestId?, candidateRevision, takeaway }`（`takeaway` 1–500 字）
    - `{ action: 'retire', expectedRevision, requestId? }`
    - `{ action: 'hard_forget', expectedRevision, requestId?, confirmed: true }`
  - 跨种类动作（如对 `profile` 传 `retire`/`correct`/`confirm_takeaway`，或对 `taste` 传 `replace_content`）返回 `400`「不支持这个操作」。
- 应答核对与返回：
  - 修改／确认／停用仅在原生回执同时匹配 `action`、`memoryId`、`outcome: 'applied' | 'replayed'`、有效 `revision` 与预期 `status`（`retire` 为 `'retired'`，其余为 `'active'`）时返回 `{ action, outcome, memoryId, revision, status }`；`hard_forget` 仅在原生 `forgetScope.canonicalMemory === 'deleted'` 时返回 `{ action: 'hard_forget', outcome, memoryId, forgetScope }`；未确认时返回 `502` 而不伪装成功。
  - 错误码保留语义并转为日常中文：`stale_revision`／`source_unavailable`／`candidate_unavailable`／`conflict`／`idempotency_conflict` → `409`；`not_available` → `404`；`invalid_content`／`invalid_request` → `400`；`invalid_action` → `403`（`401` 保持 `401`）；`mutation_unavailable` 或运行时断连 → `503`。
- 2026-11-30 在固定上游 `fe632f8f` 隔离运行时实测：`NativeClient` 的 `Cookie` + `Origin` + `x-csrf-token` 可直接通过原生 `authorizeOwnerBrowserAction`；Profile（`replace_content`、`hard_forget`、`stale_revision` 409、`capsule` 超 300 字 `invalid_content` 400）与私有 Taste（`private/taste/*.md` 的 `correct`、`retire`、`hard_forget`、`stale_revision` 409，且已停用的条目仍可直接 `hard_forget`）均按上述回执落地，事后重读 `GET /api/memory/...` 与原生状态一致；公开 Taste（`docs/taste/vignettes/*.md`）在 `taste-home` 未配置 `origin` 远端时走 `publishTasteProjection` 会被原生拒绝为 `503 mutation_unavailable`，适配层如实向前端报出，不掩盖也不另写本地文件。

`GET /xbot-api/memory/:kind/:id/source?revision=…` 转接原生 `GET /api/memory/:kind/:id/source?revision=…` 来源读取，将 Profile 的来源数组和 Taste 的单一来源坐标统一投影为 `{status:'ready'|'not_recorded'|'unavailable',sources:[{label,occurredAt,canOpen,threadId?,messageId?}]}`。原生没有提供时间时 `occurredAt:null`。版本冲突保持 409，须重读列表后再查看；权限错误保持 401／403；不可读不能显示成“还没有记忆”。会话便笺则转接原生 `GET /api/memory?threadId=…` 的会话键值读取。

`GET /xbot-api/memory/matters`（可选 `query`、`cursor`、`limit`）转接原生 F332 `GET /api/memory/matters`（`management: true` 目录），返回：

```ts
{
  kind: 'matters'; readStatus: 'ready'|'partial'|'unavailable';
  entries: Array<{
    id:string; title:string; content:string; revision:number;
    status:'active'|'retired'|'unknown'; entryCount:number;
    summaryStatus?:'sources_changed'; updatedAt?:number|string; createdAt?:number|string;
  }>;
  nextCursor?:string;
}
```

- 目录里标为 `unavailable: true` 的事项不进入 `entries`，只把目录 `readStatus` 降为 `partial`（仍有可读事项）或 `unavailable`（全部不可读）。
- 原生返回 `503 matter_memory_unavailable` 时，目录接口收敛为 `{kind:'matters', readStatus:'unavailable', entries:[]}`，不拖垮整页；其余 `401`／`403`／`400` 及运行时断连仍如实报错。

`GET /xbot-api/memory/matters/:id`（可选 `cursor`、`limit`、`expectedRevision`、`history`）转接原生 `GET /api/memory/matters/:matterId`，投影每条记录的正文、状态、引用原文（仅 `sourceStatus === 'current'` 时保留 `quote`）与来源坐标：

```ts
{
  matter: {
    id:string; title:string; content:string; revision:number;
    status:'active'|'retired'|'unknown'; summaryStatus?:'sources_changed';
    updatedAt?:number|string; createdAt?:number|string;
  };
  entries: Array<{
    id:string; status:'active'|'superseded'|'retired'|'unknown';
    sourceStatus:'current'|'changed'|'thread_only'|'unknown';
    summary?:string; quote?:string; recordedAt?:number|string;
    source:{ canOpen:boolean; threadId?:string; messageId?:string; occurredAt:number|string|null };
  }>;
  nextCursor?:string;
}
```

- 仅当 `source` 同时包含有效 `threadId` 与 `messageId`（`MatterSourceCoordinate` 或 `kind:'message'`）时 `canOpen: true`；纯对话指针（`kind:'thread'`）仅投影 `threadId` 且 `canOpen: false`。`409 stale_revision`、`404 not_available`、`400 invalid_cursor` 与 `401`／`403`／`503` 保持原状态码。

- owner 身份、Origin、CSRF 由现有 NativeClient 沿用原生会话；「关于你」与「你的偏好」仅开放上述 `POST /xbot-api/memory/profile|taste/:id/actions`，「事项」（含 `/matters/*/actions`）与其余 HTTP 方法（`PUT`/`PATCH`/`DELETE`）仍返回 `405`；不开放 `write-receipt`，也不另建存储或检索。
- Profile 按原生条目／整份文档展示；Taste 显示已保存的内容及可编辑的 `takeaway`／`scene`／待确认 `candidate`；事项按原生事项与条目投影展示。`pendingCount` 只表示另有待确认修改／候选，不把候选当已保存内容。
- 在单聊原有记忆页按需展开「关于你」「你的偏好」「事项」；不注入对话、不在群聊显示。事项与会话便笺仍只读展示，既有后端便笺路由不改，本轮不增加事项或便笺写入入口。
