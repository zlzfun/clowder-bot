# 正式前端：猫猫模板接口约定（2026-11-03）

状态：已实现并通过真实 HTTP 联调。补丁 P005 已退出：模板库与创建预约由 Bot 展示层存储（`cat-templates.json`）承载，默认种子来自未打补丁的原生 `GET /api/cat-templates` 与适配层 `faceTools`，按模板创建统一组合未打补丁的 `POST /api/cats`；完整实现说明见 [后端设计](cat-templates-design.md)。

用户本轮要求：正式前端、每种猫一个默认模板、平铺列表、从零开始放最后、删除冗余说明。前端不能依赖 template-lab 的 fixture/sessionStorage。数据必须来自真实接口；失败明确显示，不能回退假成功。

## DTO

```ts
type Choice = {mode:'inherit'} | {mode:'explicit'; value:string};
type BreedChoice = {mode:'auto'} | {mode:'explicit'; breedId:string};
interface CatConfig {
  runtimeId:string|null;
  breed:BreedChoice;
  model:Choice;
  effort:Choice;
  portrait:{roleDescription:string; personality?:string; teamStrengths?:string; strengths?:string[]; caution?:string|null};
}
interface CatTemplate extends CatConfig {
  id:string;
  revision:number;
  name:string;
  nameHint:string;
  source:{kind:'native-seed'|'user'; breedId?:string; variantId?:string};
}
interface Breed {id:string;name:string}
```
模型为空/跟随 Agent 默认：保存 Choice.inherit。effort 是否支持以原生 runtime-models 为依据：模型的 efforts 优先，其次匹配查询模型的 effortOptions；字段缺失=未知，显式空数组=不支持。未知可保留原显式值并手填，不能降档，也不需要常驻长篇说明；具体错误在失败时显示。

## 模板

- GET `/xbot-api/cat-templates` → `{templates:CatTemplate[], breeds:Breed[]}`。默认 8 个，不按族分组；每个内置猫种一个，不复制所有 variant。
- GET `/xbot-api/cat-templates/:id` → `{template:CatTemplate}`。
- 列表和单项都把未编辑的内置模板呈现为指定猫种、继承模型、继承推理强度。猫种和画像来自所选模板，执行配置由本机 Agent 解析。界面可以展示探测到的默认型号，提交的值始终是 `inherit`，除非用户另作选择。已编辑的内置模板和自建模板返回保存的配置。
- POST `/xbot-api/cat-templates` body `{name,nameHint,...CatConfig}` → `{template:CatTemplate}`，201。
- PUT `/xbot-api/cat-templates/:id` body `{name,nameHint,...CatConfig,expectedRevision:number}` → `{template:CatTemplate}`。
- DELETE `/xbot-api/cat-templates/:id` body `{expectedRevision:number}` → `{status:'ok'}`。
- 409 显示简短冲突提示并重新读取；404 不可假装已保存；删除模板不改已有猫猫。
- 任何来源 ID、修订、来源变体均仅内部使用，不在正常页面列出来。

## Agent 和模型

- 继续 GET `/xbot-api/agents`，返回的 `agents` 沿用现有 DTO。不得以 fixture 填充。
- POST `/xbot-api/agents/:id/models` body `{model?:string,refresh?:boolean}` → 原生 runtime-models 响应：`{status:'live'|'configured'|'unavailable',models:[{value,label,efforts?:[{value,label}]}],defaultModel?,defaultEffort?,selectedModel?,effortOptions?:[{value,label}]}`。
- 查询只按已发现 runtimeId，不提供自定义命令、供应商、凭据。
- Codex 的可选模型来自固定版本 Clowder AI 的 `POST /api/cats/runtime-models`。它运行本地 `codex debug models`；`live` 表示成功读取选择器目录。安装、登录、模型列在目录中和完成一次回复是四件不同的事。

## 创建

- POST `/xbot-api/bots` body `{name,catConfig:CatConfig,idempotencyKey:string,sourceTemplate?:{id,revision},avatar_seed?,timezone?}` → 沿用 `{name,native_id}`。`idempotencyKey` 必须是 UUID；相同请求重试复用同一个值，配置改变时生成新值。
- 原生保存成员与创建回执，模板库在 Bot 展示层保存创建预约并复用原生 `POST /api/cats` 的 `memberCreationReceipt`。超时后重试返回同一成员；同一键配不同请求返回 409。来源模板在首次预约前已改变时返回 409；预约成功后即使来源模板被修改或删除，原请求仍可安全重试。
- `catConfig` 是所选模板的独立副本，展开微调后发送修改后的值。`sourceTemplate` 只是来源/修订检查，模板不随猫猫一起改变。
- 完全从零不传 sourceTemplate，配置项直接展开；有模板时默认收起。创建按钮禁用只基于必填/明确无法使用，不把未知模型自行判定成不存在。
- 2026-11-11 起，日常新建猫猫在圆形「新建」弹窗（`quick-create`）走 `simple` 形态，仅组合未打补丁的 `POST /api/cats`；带 `catConfig` 与来源模板的完整模板创建及「从零开始」入口收在「更多设置」后面（此前依赖的历史补丁 `P005` 已于 2026-11-30 第 30 轮退出，现统一经 `cat-templates.json` 与 `BotBridge.createTemplateCat` 组合未打补丁 `POST /api/cats`）。创建成功后关闭弹层并进入单聊。创建接口返回的是成员回执；打开空单聊会另外请求这只猫发送问候，回复或执行错误以原生消息记录为准。
- 原 `templateId` 是头像/角色兼容字段，不能用它传新模板 ID。

- 全部受支持的本机 Agent（`claude`、`codex`、`kimi`、`opencode`）统一在 `BotBridge` 中组合未打补丁的 `GET /api/cat-templates`、Agent 探测、模型能力查询（`POST /api/cats/runtime-models`；`opencode` 按已安装探测返回 `{status:'configured', models:[], effortOptions:[], defaultModelSource:'tool_config', message:'configured_only'}`，显式 `effort` 返回 422）与未打补丁 `POST /api/cats`（带 `onboarding:clowder-bot-template:cat:<idempotencyKey>` 幂等键）：仅当原生目录中已存在该 `breedId` 时才传入 `breedId`，否则省略 `breedId` 并传入 `color`，由原生按新成员建猫。

## 已有猫猫

`GET /xbot-api/bots/:name` 增加 `cat_config:CatConfig|null` 与 `source_template:{id,revision,name}|null`；配置来自原生 cat，不从后来被修改的模板读。
原“人设卡”选择不能继续承诺实时绑定模板；编辑资料里保留直接职责编辑，新增模板只影响新建；去掉旧“应用人设卡”控件。资料 JSON 导入导出更名为“导入资料/导出资料”以免与模板混淆，行为保留。

旧人设卡后台兼容接口（`server/xbot/settings.ts`）仍暂为旧调用方保留，正式前端不再调用：
- `GET /xbot-api/persona-cards`：只读列出当前模板并投影为 `{ id, name, preview, search, default: false, readonly: true }`。
- `GET /xbot-api/persona-cards/:id`：只读返回模板职责/性格/擅长拼接文本（`readonly: true`）。
- `PUT /xbot-api/bots/:name/persona-card`：将指定模板的职责/性格/擅长一次性复制到已有猫猫（调用原生 `PATCH /api/cats/:id` 并带 `expectedRevision`）。
- 其余对 `/xbot-api/persona-cards` 与 `/xbot-api/persona-cards/*` 的写方法一律返回 `501`（`模板保持原样；请在猫猫的职责里改它的角色。`）；`GET /xbot-api/bots/:name` 返回的 `persona_card` 字段固定为 `null`。

若已有缅因猫等本机 `native_tool` 猫猫因成员上残留的旧显式 `defaultModel` 报 `model_not_found`：
- 单聊与群聊的 `ended` 会带上原生 `metadata.cliDiagnostics.reasonCode`（`code: 'model_not_found'` 与可读详情），且仅在该成员仍为带非空 `defaultModel` 的受支持 `native_tool` 时附带 `resetAgent: { bot: string }`。
- `PUT /xbot-api/bots/:name/agent` 除 `{ runtimeId }` 外还接受 `{ resetDefaults: true }`，校验当前可恢复的本机 Agent 并校验非忙状态后，重新绑定该 Agent 并清回默认模型与推理强度（`defaultModel: ''`, `cli.effort: null`, `cli.serviceTier: null`），保留猫与聊天记录；也可在资料 › 高级 ›「执行 Agent」里手动重选。有任务正在执行或排队时 409 拒绝，不强行中断。
