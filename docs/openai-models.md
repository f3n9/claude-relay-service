# OpenAI / Codex 模型发现

`GET /openai/models` 和 `GET /openai/v1/models` 使用与 Responses 相同的 API Key
鉴权、OpenAI 权限检查及账户调度逻辑。支持专属账户、分组和共享池；返回本次选中账户的
上游模型目录，不聚合整个池，也不使用静态模型表兜底。

```bash
curl 'http://localhost:3000/openai/models?api-version=2025-04-01-preview&client_version=0.153.4' \
  -H "Authorization: Bearer $RELAY_API_KEY"
```

- ChatGPT OAuth 账户：访问 `https://chatgpt.com/backend-api/codex/models`，使用账户的
  access token 和 ChatGPT account ID，并复用 token 刷新及代理配置。
- OpenAI-Responses 账户：在 `baseApi` 上拼接 `/models` 或 `/v1/models`，与请求路径一致，
  避免重复 `/v1`。例如 `baseApi=https://host/openai` 对应 `/openai/models`，
  `baseApi=https://host/v1` 对应 `/v1/models`。公共 `api.openai.com` 始终使用 `/v1/models`。
- `client_version` 会传给上游。兼容提供商的 `api-version` 使用账户配置；公共 OpenAI 和
  ChatGPT OAuth 不附加该参数。客户端的 API Key 和 Cookie 不会转发给上游。

响应同时包含标准 OpenAI 的 `{ object: "list", data: [...] }` 和 Codex 的
`{ models: [...] }`。保留上游明确声明的推理配置，缺失时按下表补充。
上游只有标准模型 ID 时，补充 Codex 基础协议字段、推理选项及已公开确认的输入模态；
不推测上下文窗口或工具能力；
模型 ID 可发现不代表上游保证该模型支持 Responses 或所有 Codex 工具。

列表会排除 API Key 的 `restrictedModels` 黑名单（启用模型限制时），并遵循 OAuth
账户的 `supportedModels` 限制。响应不缓存，避免不同 Key 或账户共享目录。

### Codex CLI 0.156.0 的 `/model` 列表

服务端返回模型不等于 Codex 一定会在 `/model` 中展示。Codex CLI 0.156.0 对自定义
`base_url` 默认使用内置模型目录；仅在启用 API Key 模型发现、且为该提供商配置显式
`model_catalog_url` 后，才会请求中转服务的模型目录。仅配置 `model` 或仅在账户中设置
「模型列表展示规则」不能改变客户端模型选择器。

在 Codex 的 `~/.codex/config.toml` 中，为实际使用的提供商增加以下配置（保留现有
鉴权、`base_url` 等字段）：

```toml
[features]
api_key_model_discovery = true

[model_providers.crs]
base_url = "https://your-relay.example/openai"
model_catalog_url = "https://your-relay.example/openai/models"
```

重新启动 Codex 后，先用 `codex debug models` 查看客户端实际加载的 `models` 条目，
再用 `/model` 选择。`codex debug models --bundled` 只显示客户端内置目录；不要据此
判断服务端是否返回了新模型。若仍只看到内置目录，先用实际 API Key 请求
`GET /openai/models`，核对返回的 `models[].slug` 是否有目标模型，以及账户展示规则、
API Key 黑名单和 OAuth 账户的 `supportedModels` 是否允许该模型。

无可调度账户时返回调度器错误；上游拒绝访问或不提供 models 接口时返回对应 HTTP 错误。
超时返回 504，网络错误、重定向或非法目录返回 502。这些发现错误不会自动禁用推理账户。
无需新增配置；部署后仍需使用实际 Key 验证上游是否支持模型发现。

## 账户模型展示规则

新增或编辑 OpenAI OAuth / OpenAI-Responses 账户时，可填写「模型列表展示规则」。
每行一条，也支持逗号分隔，例如：

```text
gpt-5
gpt-5.6-*
```

- 完整匹配：`gpt-5` 不包含 `gpt-5.1`，区分大小写。
- 通配匹配：只有 `*` 是通配符，表示零个或多个字符；其他字符按字面匹配。
- 多条规则命中任意一条即可保留；全部不命中时返回空列表。
- 留空或清空规则时返回全部上游模型（仍受 API Key 黑名单、账户 supportedModels 限制）。
- 仅过滤 `/openai/models` 和 `/openai/v1/models`，不改写模型 ID，也不改变推理权限或调度。

管理 API 字段为 `modelDiscoveryPatterns`（字符串数组），例如
`["gpt-5", "gpt-5.6-*"]`。更新时省略字段会保留原值，传 `[]` 清空。
最多 100 条规则，每条最多 200 个字符。已有账户无需迁移，默认不限制展示。

## 自动补充推理选项

仅补充模型目录中的 `supported_reasoning_levels` 和 `default_reasoning_level`，
不修改 Responses 请求中的 `reasoning.effort`。客户端选择后仍由后端验证参数。
GPT-6/6.1/6.2 的能力见下方 2026-12-03 核对结果；以下原有模型的能力范围于
**2026-09-05** 核对 OpenAI 官方公开模型页：

| 模型 ID（完整匹配） | 支持的 effort | 目录默认值 |
| --- | --- | --- |
| `gpt-5.6-sol` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `medium` |
| `gpt-5.6-terra` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `medium` |
| `gpt-5.6-luna` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `medium` |
| `gpt-5.5` | `none`, `low`, `medium`, `high`, `xhigh` | `medium` |
| `gpt-5.4` | `none`, `low`, `medium`, `high`, `xhigh` | `none` |
| `gpt-5.3-codex` | `low`, `medium`, `high`, `xhigh` | `medium`（采用官方指南建议） |
| `gpt-image-2` | 无公开 reasoning effort 选项（空数组） | `null` |
| 其他模型 | `medium` | `medium`（通用兜底） |

### GPT-6.3 Astra（2026-12-16）

按 [OpenAI 官方模型页](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 核对：
`gpt-6.3-astra` 接受文本、图片和音频，输出文本。固定推理档位为 `low`、`medium`、
`high`、`xhigh`、`max`。服务目录默认选择 `medium`，不强制改写请求中的 `reasoning.effort`。
持久推理是独立模式，使用时应省略 `effort`。视频理解是工具能力，不添加 `video` 输入模态。

`/openai/models` 和 `/openai/v1/models` 仅对完整匹配的 `models` 条目补充缺失字段，
上游明确的能力限制优先。更新后刷新客户端模型目录即可读取新的图片和推理选项。

### GPT-6 / 6.1 / 6.2（2026-12-03）

已重新核对官方模型目录、各型号模型页和推理指南：

| 模型 ID（完整匹配） | 输入模态 | 输出模态 | 支持的 effort | 目录默认值 |
| --- | --- | --- | --- | --- |
| `gpt-6.2-astra`、`gpt-6.2-sol` | `text`, `image` | `text` | `low`, `medium`, `high`, `xhigh`, `max` | `medium`（本服务选定） |
| `gpt-6.1-sol` | `text`, `image` | `text` | `low`, `medium`, `high`, `xhigh`, `max` | `medium`（官方默认） |
| `gpt-6.1-terra` | `text`, `image` | `text` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `medium`（官方默认） |
| `gpt-6-astra` | `text`, `image` | `text` | `low`, `medium`, `high`, `xhigh`, `max` | `medium`（本服务选定） |
| `gpt-6-sol`、`gpt-6-luna` | `text`, `image` | `text` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `medium`（官方默认） |
| `gpt-6-cyber` | `text`, `image` | `text` | 模型页未列出可选范围，保留通用兜底 | `medium`（通用兜底） |

GPT-6.1 Sol、GPT-6.2 Astra/Sol 不支持 `none` 或 `minimal`，GPT-6 Astra 不支持 `none`。
公开 API 支持范围未包含 `ultra`；不将客户端或内部配置的额外档位作为公开 API 能力。
GPT-6 Cyber 需要组织获批 Daybreak Red 权限，目录能力不代表账户已获授权；
其模型页未公开 effort 范围，因此只补充已确认的输入/输出模态，不猜测完整推理选项。

此前 GPT-6.1 Sol 只登记了推理范围，GPT-6.1 Terra 和 GPT-6.2 Astra/Sol 未登记能力，
标准目录转换时会回退到仅文本，从而使读取目录的客户端禁用图片上传。
现有 GPT-6 Sol/Luna/Astra 的图片输入声明也已复核。
当上游目录包含完整匹配的模型 ID 且展示规则允许返回时，在 Codex `models` 条目中补充：

- `supported_reasoning_levels` 和 `default_reasoning_level`：按上表补充。
- `input_modalities: ["text", "image"]`。
- `output_modalities: ["text"]`。

`/openai/models` 与 `/openai/v1/models` 均适用，兼容标准 `data` 和原生 `models` 上游目录。
上游明确的推理声明、输入/输出模态数组（包括空数组）优先；标准 `data` 列表保持原样。
不会自动添加模型、放宽展示过滤或按前缀推断自定义部署名的能力。
上游标准目录明确提供的 `output_modalities` 数组也会保留到 Codex 条目。
模型支持图片生成工具不表示模型本身具有图片输出模态。

部署更新后重启服务，并让客户端刷新模型目录缓存或重新连接自定义提供商。
检查 `/openai/models` 或 `/openai/v1/models` 的对应 `models` 条目包含 `image`。
若上游明确声明 `input_modalities: ["text"]` 或 `[]`，本服务保留该部署限制；
需要先核对上游的模型映射与能力声明。

图片请求通过现有 Responses 链路传递 `input_image`，保留内联 Base64、`image_url`、
`file_id` 和 `detail`。本地测试覆盖上述七个通用型号的直通开关及 Codex 适配开关，
以及真实 HTTP 模型目录与图片请求转发。未调用真实 OpenAI/Azure 账户进行图片识别验证。

来源：

- https://developers.openai.com/api/docs/models/all
- https://developers.openai.com/api/docs/models/gpt-6.2-astra
- https://developers.openai.com/api/docs/models/gpt-6.2-sol
- https://developers.openai.com/api/docs/models/gpt-6.1-sol
- https://developers.openai.com/api/docs/models/gpt-6.1-terra
- https://developers.openai.com/api/docs/models/gpt-6-astra
- https://developers.openai.com/api/docs/models/gpt-6-sol
- https://developers.openai.com/api/docs/models/gpt-6-luna
- https://developers.openai.com/api/docs/models/gpt-6-cyber
- https://developers.openai.com/api/docs/guides/deployment-checklist#set-up-reasoningeffort
- https://developers.openai.com/api/docs/guides/reasoning#reasoning-effort

### 原有模型来源

来源：

- https://developers.openai.com/api/docs/models/gpt-5.6-sol
- https://developers.openai.com/api/docs/models/gpt-5.6-terra
- https://developers.openai.com/api/docs/models/gpt-5.6-luna
- https://developers.openai.com/api/docs/models/gpt-5.5
- https://developers.openai.com/api/docs/models/gpt-5.4
- https://developers.openai.com/api/docs/models/gpt-5.3-codex
- https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide

GPT-6 Astra、GPT-6.2 Astra/Sol 的来源未明确 API 默认值，因此本服务选择 `medium`；Codex 指南建议
交互编程使用 `medium`，不将其标为已确认的 Azure 默认值。其他五个型号的默认值来自模型页。
未加入公开 API 模型页未声明的 `ultra` 等档位。

上游能力声明优先，包括明确的空选项数组或 `null` 默认值。若上游只给出支持范围，
缺失的默认值会从该范围内选择；不会添加上游未声明的额外档位。
标准 `data` 列表保持原样，补充信息只放在返回的 Codex `models` 条目中。

Azure 自定义部署名称、日期后缀和未列出的型号不会按前缀猜测能力，而是使用通用兜底。
兜底 `medium` 仅是服务提供的客户端选项，不保证任意模型都接受 reasoning 参数。
公开 API 支持范围也不保证每个 Azure 部署版本一致；实际部署须支持客户端选择的档位。

### GPT Image 2

于 2026-09-05 核对官方模型页、Images API 参数说明及图片生成指南，未发现
`gpt-image-2` 公开可配置的 `reasoning.effort` / `reasoning_effort` 档位。
因此显式返回 `supported_reasoning_levels: []`、`default_reasoning_level: null`，
不采用未知模型的 `medium` 兜底。这表示目录不宣称可选推理档位，不代表模型内部没有推理能力。

图片 API 提供的是 `quality: low | medium | high | auto`，默认 `auto`，不能当作 reasoning 档位。
通过 Codex Responses 图片工具生成图片时，外层文本模型的 reasoning 与图片工具的 quality
是独立参数；本次目录配置不修改图片请求。上游明确声明的能力元数据仍然优先。

来源：

- https://developers.openai.com/api/docs/models/gpt-image-2
- https://developers.openai.com/api/reference/resources/images/methods/generate
- https://developers.openai.com/api/docs/guides/image-generation

## 自动补充输入模态

原有映射于 **2026-09-18** 核对官方模型页、文件/音频指南和 Codex 协议；
GPT-6/6.1/6.2 已于 **2026-12-03** 重新核对（见上文）。标准 OpenAI/Azure
模型列表经转换后，不再一律声明 `input_modalities: ["text"]`：

| 已确认的模型 | 补充的 `input_modalities` |
| --- | --- |
| `gpt-6.3-astra` | `["text", "image", "audio"]` |
| `gpt-6.2-astra`、`gpt-6.2-sol`、`gpt-6.1-sol`、`gpt-6.1-terra`、`gpt-6-astra`、`gpt-6-sol`、`gpt-6-luna`、`gpt-6-cyber` | `["text", "image"]` |
| `gpt-5.6-sol`、`gpt-5.6-terra`、`gpt-5.6-luna`、官方别名 `gpt-5.6` | `["text", "image"]` |
| `gpt-5.5`、`gpt-5.4`、`gpt-5.3-codex`、`gpt-image-2` | `["text", "image"]` |
| `gpt-5`、`gpt-5-mini`、`gpt-5-nano`、`gpt-5.1`、`gpt-5.2` | `["text", "image"]` |
| `gpt-4.1`、`gpt-4.1-mini`、`gpt-4.1-nano`、`gpt-4o`、`gpt-4o-mini` | `["text", "image"]` |
| `gpt-audio`、`gpt-audio-mini` | `["text", "audio"]` |
| `gpt-realtime`、`gpt-realtime-mini` | `["text", "image", "audio"]` |

同时支持上述模型页列出的已核实快照名，例如 `gpt-5.4-2026-03-05`、
`gpt-5.5-2026-04-23`、`gpt-image-2-2026-04-21`；具体映射在
`src/utils/openaiModelModalities.js`。只做完整 ID 匹配，不给任意后缀或 Azure 自定义部署名猜测能力。

处理规则：

- 上游明确的 `input_modalities` 数组优先，包含空数组和仅文本配置。标准 `data` 条目中的
  模态扩展也会保留到 Codex `models` 条目，避免被固定 `text` 覆盖。
- 上游缺失模态且模型已核实：无论原生 `models` 还是标准 `data`，均补充已知能力。
- 未知标准模型缺失模态：保持仅文本；未知原生 Codex 模型缺失模态：保留省略字段的旧行为，
  由客户端应用默认值。自定义多模态部署可以由上游明确返回 `input_modalities`。
- 标准 `data` 列表、模型 ID、展示规则、推理配置及账户调度保持原有行为。本服务不下载附件，
  不因为发现模型支持某种模态而新增相应 API 路由。

### 图片、文档与语音的边界

Codex 的模态枚举为 `text`、`image`、`audio`，没有 `document`、`file`、`pdf` 或 `video`。
不要将这些文件类别加入 `input_modalities`，否则客户端可能无法解析整个目录。
本机 ChatGPT 26.915.31029 的图片控件会检查 `inputModalities.includes("image")`；修正目录
可以解除由错误的仅文本声明导致的图片附件禁用，客户端需要刷新其模型目录缓存。

- **图片**：视觉模型通过 Responses 的 `input_image` 接收。`gpt-image-2` 的图像输入主要用于
  Images 编辑接口；它不是可直接作为外层模型调用 `/responses` 的通用对话模型。本服务现有
  `/images/generations` 不等同于图片编辑接口，目录元数据不表示已新增 `/images/edits`。
- **文档**：使用 Responses 的 `input_file`。官方 API 对 PDF 提取文字和页面图像，非 PDF
  文档主要提取文字；因此视觉模型应声明 `text,image`，不新增 `document` 模态。
  本服务保留内联 `file_data`、`file_url` 和 `file_id`；实际支持的文件类型仍由 Azure 部署决定。
  使用 `file_id` 时须由选中后端可访问；本服务尚未提供 OpenAI Files 上传路由。
  桌面端的本地文件工具、云端文件上传和模型输入是不同处理路径，不能只凭目录保证所有附件可用。
- **语音**：上述 GPT-5、GPT-6 至 6.2 视觉模型公开的是文本和图片输入，不将原始音频能力强行加给它们。
  Codex F8 通过独立的 WebSocket 连接，和 Responses 图片、音频输入分开处理。
  服务接受 `/openai/realtime`、`/openai/v1/realtime`、`/openai/live`、`/openai/v1/live`。
  对直接升级 `/openai` 的客户端，`gpt-live-` 开头的模型走 Live，其他走 Realtime。
  反向代理需同时覆盖 `/openai` 本身及子路径，按 README 透传 Upgrade 和 Connection。
  API 账户需在其基础路径下提供 `/v1/live` 或 `/v1/realtime`（已有 `/v1` 不重复）。
  Azure 公有云资源域名例外：Live 使用 `/openai/v1/live/sessions`，首帧转为
  `session.start`。`gpt-live-1.1-codex` 默认原样传递，仅在部署名不同时通过服务环境变量
  `AZURE_OPENAI_LIVE_DEPLOYMENT` 指定实际部署名。Realtime 使用 `/openai/v1/realtime?model=部署名`。
  两者不带 `api-version`，使用账户的 `api-key` 请求头。使用 Azure OpenAI 资源端点，
  不自动跟随重定向。参见 [Live](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live)
  和 [Realtime](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-websockets)。
  其他模型名原样转发，须匹配上游部署。日志 `Realtime upstream rejected handshake` 中的
  `endpoint` 和 `status` 表示所选上游拒绝握手。仅对 `response.done` 中的 usage 统计
  token，未覆盖 Live 按时长计费。
  桌面听写、实时语音还可能调用客户端独立服务，不能仅靠增加模态字段启用。

验证包含标准/原生目录、双路由 HTTP 返回、上游模态优先、展示过滤、旧模型兼容，以及
Responses 中图片和文件内容在开启/关闭直通及 Codex 适配时不丢失。未使用真实 Azure 凭据
验证图片识别、文档解析或音频推理；元数据与本地模拟转发测试不代表这些端到端功能已验证。

公开来源（前八个模型页见上文，此处补充其他型号与协议说明）：

- https://developers.openai.com/api/docs/models/gpt-image-2
- https://developers.openai.com/api/docs/models/gpt-5
- https://developers.openai.com/api/docs/models/gpt-5-mini
- https://developers.openai.com/api/docs/models/gpt-5-nano
- https://developers.openai.com/api/docs/models/gpt-5.1
- https://developers.openai.com/api/docs/models/gpt-5.2
- https://developers.openai.com/api/docs/models/gpt-4.1
- https://developers.openai.com/api/docs/models/gpt-4.1-mini
- https://developers.openai.com/api/docs/models/gpt-4.1-nano
- https://developers.openai.com/api/docs/models/gpt-4o
- https://developers.openai.com/api/docs/models/gpt-4o-mini
- https://developers.openai.com/api/docs/models/gpt-audio
- https://developers.openai.com/api/docs/models/gpt-audio-mini
- https://developers.openai.com/api/docs/models/gpt-realtime
- https://developers.openai.com/api/docs/models/gpt-realtime-mini
- https://developers.openai.com/api/docs/guides/file-inputs
- https://developers.openai.com/api/docs/guides/audio-chat-completions
- https://developers.openai.com/codex/app-server
- https://github.com/openai/codex/blob/main/codex-rs/protocol/src/openai_models.rs
