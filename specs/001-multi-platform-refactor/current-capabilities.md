# 现有业务功能盘点

审计对象为远端 main 的 acdacd4，项目版本 0.21.0。平台行为按仓库实现和模拟测试记录。指定模型是否能在实际账户或中转端点运行，需做真实连通性核验。各表记录盘点时的现行行为，首轮决定见文末。

## 平台和接入能力

| 编号 | 现有行为与使用场景 | 建议及取舍 |
| --- | --- | --- |
| PL-01 | OpenAI 生成用 /images/generations，编辑用 /images/edits，增强用 /responses。目前 fast/balanced 走 gpt-image-2.6-flare，quality 走 gpt-image-2.6-sunburst。增强模型硬编码 gpt-5.6-luna。适合单独部署以及兼容接口中转。 | 保留平台，删除现有模型路由。原生质量按所配置模型和端点验证，默认 auto。 |
| PL-02 | Gemini 生成与编辑用 generateContent，图片和文字都通过 GenAI SDK，API 路径版本 v1beta。生图模型硬编码 gemini-nano-banana-3，增强模型硬编码 gemini-3.8-flash。 | 保留平台。按模型明确编辑、联网、透明及各原生选项。 |
| PL-03 | BytePlus Seedream 生成和编辑共用 ModelArk /images/generations，默认 AP 区域端点。生图硬编码 dola-seedream-5-0-pro-260628，增强用 /responses 和 seed-2-0-lite-260428。默认给出一张图，关闭水印，支持 PNG 或 JPEG。 | 可保留。三个旧预设对应同一模型和尺寸范围，删除名称相同而行为几乎重复的路由。 |
| PL-04 | 自定义 API 基础地址和一个通用密钥。自定义地址只应用于所选平台，并同时覆盖该平台的图片和提示词增强端点。 | 保留对需要中转的用户有价值。需要决定是否继续支持以及是否要求增强端点独立配置。 |
| PL-05 | 请求级 provider 覆盖环境平台。配置将同一个 IMAGE_API_KEY 填给三个逻辑密钥字段。切到其他平台会用其默认地址，仍可能携带原先同一凭证。当前没有 model 请求字段，模型主要由客户端硬编码。 | 根据显式模型规则删除会话覆盖，改为实例配置。 |
| PL-06 | Grok／xAI 当前无实现、无运行配置、无测试。 | 作为扩展验证。需要正式交付时再列为发布平台。 |

实现依据见 [配置](../../src/utils/config.ts)、[注册表](../../src/server/imageProviderRegistry.ts)、[OpenAI](../../src/api/openaiImageClient.ts)、[Gemini](../../src/api/geminiClient.ts)、[Seedream](../../src/api/seedreamImageClient.ts) 和 [README](../../README.md)。

## 生成、编辑及输出控制

| 编号 | 用户可用能力 | OpenAI | Gemini | Seedream | 建议及取舍 |
| --- | --- | --- | --- | --- | --- |
| IM-01 | 纯文本生成单张图。prompt 非空，最长 4,000 字符。工具说明建议英文描述，并将画面上要出现的原文放在引号里。 | 生成接口 | IMAGE 响应模态 | 生成接口 | 保留，作为最小产品流程。 |
| IM-02 | 一张参考图的编辑、改风格、保留主体。输入是本机绝对路径，单张最多 10 MiB。 | PNG/JPEG/WebP，multipart | PNG/JPEG/WebP，内联 | PNG/JPEG，数据 URL | 保留或删除，独立于多图能力。 |
| IM-03 | 多张参考图按传入顺序提交，可修改、借用风格或合成；服务没有独立拼贴处理。 | 最多 16 张 | 最多 14 张，完整内联请求须低于 20 MB | 最多 10 张 | 需求取舍最大的内存项。可保留并收紧总量，也可只保留单图。 |
| IM-04 | imageSize 选择图像尺寸。 | 1K／2K／4K 档位换算长短边，受像素面积和 16 像素对齐约束。 | 发送 1K／2K／4K。 | 1K／2K，默认 1K。 | 改造为依所选模型展示。 |
| IM-05 | aspectRatio 指定宽高比。公共集合有 14 项，含极端长宽比。 | 长短边比最多 3，缺省尺寸由本地换算。 | 原样传给图像设置。 | 作为建议拼入提示词，结果比例由上游决定。 | 可以保留。文档要区分强约束和提示词建议。 |
| IM-06 | transparentBackground 请求透明背景。 | 设置背景参数，JPEG 组合在本地拒绝。 | 设置图像背景；启用增强时也指导只描述主体。 | 请求开启时拒绝。 | 只向经核验支持的模型开放。 |
| IM-07 | fileName 扩展名表达 PNG 或 JPEG 偏好，保存名依据实际 MIME 调整。 | PNG/JPEG，校验返回签名。 | 图像格式由上游决定；本地根据返回 MIME 决定名称。 | PNG/JPEG，限制响应并校验输出签名。 | 可保留。可独立决定是否把格式从文件名中解耦。 |
| IM-08 | useGoogleSearch 给时效性图片提供搜索背景。 | 请求开启时拒绝。 | 发起图像生成时配置 Google Search 的网页和图片搜索。 | 请求开启时拒绝。 | 按实际需求保留或删除；保留时限定支持模型，单独说明附加调用及延迟。 |
| IM-09 | 请求 quality 覆盖环境 IMAGE_QUALITY，默认 balanced。 | fast→low，balanced→high，quality→max，且切模型。 | 映射思考级别 MINIMAL／MEDIUM／HIGH。 | 映射原生提示词优化 fast／standard，两档有重复映射。 | 已确定删除公共预设。平台原生质量控制如可用则可配置，缺省有文档。 |

实现依据见 [工具声明及工作流](../../src/server/mcpServer.ts)、[输入校验](../../src/business/inputValidator.ts)、[图像边界](../../src/types/image.ts) 和各平台实现。

## 提示词增强

| 编号 | 现有行为 | 建议及取舍 |
| --- | --- | --- |
| PE-01 | 默认先调用一次同平台文字模型扩写，再调用图片模型。两阶段可以收到同一批参考图。SKIP_PROMPT_ENHANCEMENT=true 关闭增强；增强生成失败通常回退原始提示词，初始化失败或取消会终止。返回 contextMethod 用于说明分支。 | 优先确认。可删除以缩短路径，也可改为默认关闭、显式开启的独立能力。 |
| PE-02 | purpose 补充用途；category 有 photo、illustration、asset、ui-screen、graphic-design、diagram、pattern-texture 七类。已选类别时使用对应指导，省略类别时使用通用选择指导。部分类型另有生成约束。 | 若保留 PE-01，可保留用途和分类；删除增强时一并清理依赖及描述。 |
| PE-03 | blendImages、maintainCharacterConsistency、useWorldKnowledge 加入合成、角色和事实背景的写作提示。关闭增强时这些字段不会作用到生图参数。 | 建议删除独立布尔参数；需要时可直接在 prompt 说明。 |
| PE-04 | 仓库 README 可跳转安装独立图片提示词 Skill。CLI 仍识别旧 skills 子命令，向 stderr 提示迁移并以非零退出。 | 删除旧 CLI 分支和迁移断言。独立 Skill 链接可继续作为文档扩展项。 |

实现依据见 [提示词组装](../../src/business/structuredPromptGenerator.ts)、[增强分支](../../src/server/mcpServer.ts#L293)、[CLI 入口](../../src/index.ts) 和 [README](../../README.md#图片生成提示词-skill)。

## 文件、客户端及运维

| 编号 | 现有行为 | 建议及取舍 |
| --- | --- | --- |
| IO-01 | 图片自动保存到 IMAGE_OUTPUT_DIR，默认 ./image。支持相对或绝对输出目录，清理文件名，缺省自动取时间戳加随机后缀，同名常规文件可替换。MIME 决定实际扩展名。 | 保留保存能力。独立决定默认目录、同名覆盖策略和格式参数。 |
| IO-02 | 输出包含 file: URI、文件名、MIME、模型、平台、耗时、提示词分支和时间戳。实际承载方式是 MCP 文本内容内的 JSON 字符串。 | 改造为客户端可识别的小体积文件引用。先确认目标宿主对文件引用的显示与打开行为。 |
| IO-03 | 失败以 isError 和 JSON 文本错误返回，包含错误码、描述、建议和有限公共上下文。支持传递 MCP 取消信号至上游；各平台执行方式不同。 | 保留错误及取消，收紧诊断大小、时限及分类。 |
| IO-04 | 通过 stdio 启动，公开唯一 generate_image 工具。README 介绍 Codex、Cursor 和 Claude Code 安装。无 HTTP 远程服务，也无独立图片查看工具。 | 保留 stdio。可自行选择优先验证的宿主及是否需要预览。 |
| IO-05 | 包入口面向 CLI，同时导出 createMCPServer、MCPServerImpl 和部分类型。公开的 defaultOutputDir 字段未参与实际保存目录选择。 | 若产品仍只有 MCP CLI，删除无用参数及外部库表面。 |
| IO-06 | 目前用 README、server.json 和代码分别声明平台、环境变量与默认值。暂无独立平台文档。 | 按要求改为短 README、每平台一份配置说明，同步发布清单。 |

实现依据见 [文件处理](../../src/business/fileManager.ts)、[目录边界](../../src/utils/security.ts)、[返回结构](../../src/business/responseBuilder.ts)、[进程入口](../../src/server-main.ts) 和 [发布清单](../../server.json)。

## 首轮决策

用户选择 C，并在 README 的 Skill 能覆盖提示词整理时移除服务端增强。以下为选定范围及据此采用的默认边界。

| 决定 | 功能编号及行为 |
| --- | --- |
| 保留并改造 | PL-01–PL-04，三个现有平台及自定义端点。IM-01–IM-08，文本生图、单图及多图编辑、尺寸、宽高比、透明背景、格式和 Gemini 搜索，依所配置模型的能力开放。 |
| 删除 | PL-05，会话覆盖平台和隐式生图模型。IM-09，通用质量请求和配置。PE-01–PE-03，服务器扩写、增强专属参数和相关配置。IO-05 按纯 MCP 产品范围清理兼容导出和未生效字段。 |
| 改造 | PE-04，README 保留独立 Skill 安装说明，删除旧 CLI 迁移入口。IO-01–IO-04 及 IO-06，保留本地保存、文件引用、有界错误、取消、stdio 和平台文档。 |
| 后续范围 | PL-06，Grok 用于架构扩展验证。客户端内嵌预览暂缓。 |

## 提示词 Skill 覆盖核对

按 README 指向的 image-prompt-guide 及示例核对，查询版本为 fbbf2104759ea36af5c6a6a6d9f84e7cc4ac3e5f。

| 以前由服务端处理的输入 | 客户端工作流 |
| --- | --- |
| 用途、类别及画面细节 | Skill 从需求提取用途及交付物，并按需要补充媒介、构图、场景、光线、色彩。复杂请求可分段表达。 |
| 原文与原始提示词 | 指导保留画面文字的语言、大小写、标点和必要换行。用户指定逐字使用时，保留所给提示词。 |
| 多图融合及局部编辑 | 按顺序描述主图、各参考图的用途、作用区域、修改要求和保留项。示例覆盖只用第二张图的字体风格修改第一张图的标签。 |
| 角色一致性、知识和透明背景 | 外观特征及必要事实写入提示词，透明用模型支持的参数。Skill 指导保留关键特征，但没有独立的角色一致性或事实检索工作流。已选的 Gemini 搜索仍由图像平台处理。 |
| 未安装 Skill 或自动化调用 | 调用方直接提交准备好的提示词及有序参考图。模型能否看到本地参考图由客户端能力决定。不会触发独立的服务端增强。 |

文档核对足以支持移除服务器扩写。实际图像质量、宿主加载 Skill 和参考图可见性列入验收。来源为 [Skill](https://github.com/ordinarykai/skills/blob/fbbf2104759ea36af5c6a6a6d9f84e7cc4ac3e5f/skills/image-prompt-guide/SKILL.md) 与 [示例](https://github.com/ordinarykai/skills/blob/fbbf2104759ea36af5c6a6a6d9f84e7cc4ac3e5f/skills/image-prompt-guide/references/image-prompt-guide.md)。
