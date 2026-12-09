# 架构、性能与上下文审计

| 项目 | 证据 |
| --- | --- |
| 审计时间及版本 | 2026-12-10，远端 main / acdacd4，版本 0.21.0。git pull --ff-only 返回 Already up to date。 |
| 当前分支基础 | main 历史中的 0d2b3a2 已包含延迟加载、按文件长度分配缓冲区、避免 Base64 预检重复编码和临时文件重命名。本地优化分支来自更早的基线，采纳它的改动前需逐项比对。本审计以 main 为基线。 |
| 静态检查与测试 | pnpm run check:all 成功，含格式与静态检查、Knip、构建及 Vitest。21 个测试文件，414 通过，1 个 Windows 条件跳过。Node v25.8.2 触发 engines 警告，正式对比应采用仓库支持的 Node 版本。 |
| 验证范围 | 代码、现有自动化测试及本地模拟接口。模型权限、真实平台返回、SDK 内存剖析和宿主预览行为需在规划后分别验证。 |

## 现行调用路径

1. CLI 通过 stdio 注册单个 generate_image 工具。工具声明、业务编排和平台路由都在 MCPServerImpl。
2. 解析工具参数和环境，清理文件名，检查输出路径，选择平台并验证凭证。
3. 检查参考图数量，逐张读取并保留 Buffer；随后加载平台适配器并校验选项。
4. 默认按当前平台运行文本增强，可能携带同一批参考图；再调用生图。增强支持关闭，生成失败时通常回退原始提示词。
5. 解析图像，确定 MIME 和保存名，写入临时文件后重命名，向客户端返回序列化为文本的文件元数据。

实现见 [MCP 边界](../../src/server/mcpServer.ts#L342)、[平台注册](../../src/server/imageProviderRegistry.ts)、[增强策略](../../src/business/structuredPromptGenerator.ts) 和 [落盘](../../src/business/fileManager.ts#L127)。

## 主要问题及重构约束

| 优先级 | 发现 | 影响与拟验收方向 |
| --- | --- | --- |
| P0 | 平台覆盖与凭证绑定冲突。getConfig 把同一个 IMAGE_API_KEY 复制给三个逻辑字段，请求可选其他平台，而 getProviderBaseUrl 对它使用默认地址。见 [配置](../../src/utils/config.ts#L43) 和 [平台选择](../../src/server/mcpServer.ts#L361)。 | 请求可能把凭证发送给与部署意图不同的上游。固定实例平台、模型、端点及凭证，在实际请求前校验。覆盖字段用负向测试确保旧入口不能生效。 |
| P0 | 公共质量同时承担三种不同业务含义。OpenAI 用它改变质量和模型，Gemini 改思考级别，Seedream 改上游提示词优化模式且有重复路由。见 [OpenAI](../../src/api/openaiImageClient.ts#L151)、[Gemini](../../src/api/geminiClient.ts#L34)、[Seedream](../../src/api/seedreamImageClient.ts#L32)。 | 新平台会被迫实现无意义映射。把选中模型、平台原生质量和其他原生选项各自定义。删除公共质量及旧路由，不将 Gemini 思考级别等同为通用画质。 |
| P1 | 注册表只统一了工厂。平台名、参考图上限及 MIME、凭证结构、调用参数、工具说明、README 和发布清单各有分支或手写值；工具和输入校验以 OpenAI 最大张数作为公共上界。见 [类型](../../src/types/mcp.ts)、[图片校验](../../src/api/inputImages.ts#L31)、[工具](../../src/server/mcpServer.ts#L151) 和 [发布清单](../../server.json)。 | 每新增平台都需要追多个目录，声明和执行可分歧。平台以所选模型的能力描述一个来源控制文档、工具校验与上游行为，公共层不出现具体平台判断。 |
| P1 | 环境逐请求读取但缓存的适配器按平台名初始化一次，目录允许范围则由 SecurityManager 构造时读取。MCPServerConfig.defaultOutputDir 未参与真实输出。见 [配置入口](../../src/server/mcpServer.ts#L352)、[客户端缓存](../../src/server/mcpServer.ts#L390) 和 [目录边界](../../src/utils/security.ts)。 | 两套生效时刻难以推理。启动时解析配置；更新需重启；同一配置驱动校验、连接与输出。保留 SDK 按需加载。 |
| P1 | 能力校验晚于整批图像读取；无公共每请求总字节或全实例预算。验证张数及单文件上限后，最大原始参考图可达 OpenAI 160 MiB、Gemini 140 MiB、Seedream 100 MiB，尚未计入编码、请求及结果。见 [读图循环](../../src/server/mcpServer.ts#L364)、[单图限制](../../src/types/image.ts)。 | 先校验模型、参数、文件元数据和预算，再分配主体或调用平台。预算必须涵盖并发和排队，返回明确的超限或繁忙原因。 |
| P1 | OpenAI 编辑为每张参考图创建上传对象后再发 multipart，增强路径会额外构造 Base64 数据 URL。Gemini 和 Seedream 的图像路径使用内联数据。Seedream 文本增强计算 64 MB 上限，Gemini 计算 20 MB；OpenAI 文件发送和文本增强缺少本项目的统一总量规则。见 [OpenAI 编辑](../../src/api/openaiImageClient.ts#L227)、[增强请求](../../src/api/openaiCompatibleText.ts)、[Gemini](../../src/api/geminiRequest.ts#L36) 和 [Seedream 增强](../../src/api/seedreamTextClient.ts#L42)。 | 原始 Buffer、Base64、串行化或上传缓冲可在同一请求重叠。测实际 SDK 行为；能流式则使用有界传输，只有内联协议时才编码及短期保留。避免默认重复上传整批参考图。 |
| P1 | 图片响应策略不对称。Seedream 限制响应 48 MiB、解码 32 MiB，但收集块后合并、转字符串、JSON 解析，再解码；OpenAI/Gemini 由 SDK 接收完整回复，仓库内未见解码前的对等响应上限。Gemini 接收 MIME 和非空解码，未做到与 OpenAI/Seedream 一样的签名校验。见 [Seedream](../../src/api/seedreamImageClient.ts#L242)、[OpenAI](../../src/api/openaiImageClient.ts#L185) 和 [Gemini](../../src/api/geminiImageResponse.ts#L303)。 | 优先让接收体积、解码体积和写入有明确上限，并验证实际图像。SDK 无法限制完整响应时评估最小替代传输，先比较性能和维护成本。 |
| P1 | 取消在上游调用多处传递，读图逐文件检查，保存过程本身未收信号；不同适配器的超时、重试及错误分类各自为政。见 [编排](../../src/server/mcpServer.ts#L371)、[落盘](../../src/business/fileManager.ts#L127)、[Seedream 图片超时](../../src/api/seedreamImageClient.ts#L341) 和 [Gemini 图片请求](../../src/api/geminiClient.ts#L69)。 | 明确队列等待、请求、读取及落盘各阶段的取消语义、时间预算及资源回收。付费生图重试须有清晰边界和请求计数。 |
| P1 | 返回体小但不是真正的 MCP 文件链接。错误脱敏能过滤部分字符串，没有全局字符预算。prompt 单字段限长，purpose、文件名及上游可公开诊断缺少同等长度约束。见 [返回](../../src/business/responseBuilder.ts)、[输入](../../src/business/inputValidator.ts#L141)、[日志](../../src/utils/logger.ts#L44)。 | 保持文件元数据的小体积，固定错误结构和字节上限。验证真实客户端能打开输出；预览若获批准，再单独定义传输、尺寸和宿主行为。 |
| P1 | 输入支持客户端提出的本地绝对路径，最终凭扩展名判断 MIME；输出检查以字符串路径为主。已有打开方式、同名符号链接及临时文件替换防护，但目录真实路径与读取授权在新边界中仍需明确。见 [读写](../../src/business/fileManager.ts) 和 [目录检查](../../src/utils/security.ts)。 | 保留并重验常规文件、非普通文件、路径边界、实际格式、同名替换和跨平台行为。 |
| P2 | 类型适配、上游网络分类、文本客户端错误和默认值重复；旧 skills 分支、字符串形式内部引用图、默认目录导出和旧测试矩阵仍在。早期 README 安装端点示例与发布清单需同步审计。 | 逐项按新业务合同删除，聚合确实同义的错误处理。测试直接覆盖行为，避免维护大量彼此等价的参数矩阵。 |

## 建议的平台边界

- **入口和编排**负责读取已解析的实例设置、工具声明、请求顺序、取消、保存和返回。平台接入只需要新增平台目录并注册，不改动通用调用流程。
- **平台配置与能力**在每个平台目录中维护模型能力、原生参数、合法值、缺省策略、端点、序列化及响应适配。同一平台内部可用只读常量模块来管理，公共常量模块只存跨平台策略，如工具名和通用限制。设置的生图模型是用户输入；平台常量不提供生图默认模型。不要把局部封包字面量集中成跨平台依赖。
- **适配器合同**覆盖选择的模型、适用操作和参数校验、上游请求、标准化图像结果及错误。共用传输、文件、诊断等设施根据真实重复提取。适配器可以选择 SDK、流式下载或内联返回，交由公共边界执行统一的字节预算与保存策略。
- **提示词准备**按已选范围移到客户端。服务端直接处理生图和编辑，删除文字模型创建与缓存、提示词生成、扩写回退、增强开关和专属参数。README 保留可选 Skill，直接调用也可以传入完整提示词。
- **Grok 扩展示例**用可返回 URL 或 Base64 的测试平台验证共同合同能容纳不同响应。正式接入时按 Grok 对所选模型公布的原生选项验证，例如 resolution、aspect_ratio，并为 URL 形式指定允许来源、超时和下载上限。OpenAI 指南的常用质量值适用于相应模型，较新模型还可有 xhigh 或 max，应按所选模型核验，避免重新引入通用质量路由。参考 [Grok 图像生成](https://docs.grok.com/developers/model-capabilities/images/generation) 和 [OpenAI 图像生成](https://developers.openai.com/api/docs/guides/image-generation)。

## 上下文与内存的不同口径

| 位置 | 本次结论 | 控制方式 |
| --- | --- | --- |
| 审计会话读取代码 | 生产入口、关键函数、测试名称和少量定点片段足以追链路。本次没有整仓加载依赖、构建产物、锁文件、二进制图片或大段 fixture。 | 后续也按入口、调用链和单项证据阅读。长文件通过检索和行区间处理。 |
| MCP 调用者上下文 | 模拟成功结果约 399–410 B，当前没有输出图像 Base64。工具声明较长并含多项增强说明，超长错误尚无兜底；宿主若再打开图片或回填日志会产生额外上下文，取决于宿主。 | 收窄工具参数及说明，给返回设字节上限。验证标准 resource_link 或小体积结构化结果在目标宿主的处理。参考 [MCP Tools 规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。 |
| 平台输入上下文 | 增强用参数、系统指导和参考图，而非完整会话；默认会在两个阶段送同批图。增强调用可能消耗视觉 token，额度和计费受模型影响。 | 按阶段记录文字长度、图数、编码体积；如果平台报告用量则记录用于比较。固定增强输出预算和生成提示词边界。 |
| 进程内存 | 主要压力是参考图、编码、上传封装、响应解析和并发重叠。 | 收敛底层复制、在读取前分配预算、区分资源等待及上游耗时；分别观测 RSS、V8 堆和外部 Buffer。 |

## Phase 1 执行前的验证

2026-12-10，Windows 环境按 `.nvmrc` 使用 Node v22.23.4，按 `package.json` 使用 pnpm v11.24.0。`pnpm install --frozen-lockfile` 成功，锁文件未变更。随后 `pnpm run check:all` 退出码为 0：Biome 检查 52 个文件，Knip 和 TypeScript 构建通过，Vitest 21 个测试文件通过，共 414 项通过、1 项跳过（415 项）。验证指南所列基线提交 `acdacd4` 存在且可读取。

## 本地可比较的性能基线

Windows、Node v25.8.2，直接以 node 启动本地构建产物，单个 MCP 进程和独立的回环 HTTP 模拟上游，无真实凭证、无远端时延。增强关闭。冷启动从创建子进程到收到 initialize，空闲 RSS 在 tools/list 后采集。峰值取子进程进程级最高 RSS 和 10 ms 采样中的最大值。每种调用场景仅测一次，启动空载采样五次。

| 场景 | 用时 | 空闲 RSS | 峰值 RSS | 最大 MCP result |
| --- | ---: | ---: | ---: | ---: |
| 仅初始化和列工具，5 次 | 240–249 ms，中位数 242 ms | 70.5–71.1 MiB | 70.5–71.2 MiB | — |
| OpenAI，文本生图，1 KiB 模拟输出 | 190 ms | 69.8 MiB | 85.7 MiB | 399 B |
| OpenAI，1 次编辑，8 × 2 MiB 参考图，1 KiB 输出 | 232 ms | 71.0 MiB | 162.9 MiB | 399 B |
| OpenAI，4 次并发编辑，每次 8 × 2 MiB，1 KiB 输出 | 337 ms，全部完成 | 70.8 MiB | 350.0 MiB | 399 B |
| Seedream，文本生图，16 MiB 模拟输出 | 200 ms | 70.4 MiB | 183.8 MiB | 410 B |

复测使用 PNG 签名加固定填充的体积数据，模拟服务完整读取请求，回放 data[0].b64_json 响应。峰值包括首次平台加载，编辑每次使用相同八个文件、输出文件名不同，并发完成时间为第一条提交到最后一条完成。本次测试用于观察字节搬运，不验证图片可解码性。正式基准应在受支持的 Node 版本用合法图片重复采样，固定输入及输出，记录峰值、成功数、排队和 p50/p95。以旧版本关闭增强作为内存对比基线，另外验收新版本的生图及编辑均没有文字增强调用。包下载耗时单独测量。

## 清理对象和保留的测试信号

| 对象 | 范围决策与替换 |
| --- | --- |
| 旧通用质量、隐式默认模型、按请求选择平台 | 移除类型、工具声明、配置、转换、旧兼容验证与文档。将 [配置断言](../../src/utils/__tests__/config.test.ts#L230)、[请求覆盖](../../src/server/__tests__/requestBoundaries.int.test.ts#L281) 和 [多平台交替](../../src/server/__tests__/mcpServer.test.ts#L290) 中已经失效的预期替换为配置绑定、原生默认、旧输入拒绝。 |
| 旧 skills CLI、无用的库入口和配置字段 | 删除 [旧 CLI 迁移断言](../../src/__tests__/index.test.ts#L10)。若产品只分发 CLI，移除未经采用的导出和 defaultOutputDir；保留真实 stdio 握手及延迟加载回归。 |
| Seedream 三档质量用例及超长单文件集成测试 | [Seedream 集成测试](../../src/server/__tests__/byteplusSeedreamProvider.int.test.ts) 的旧质量模式矩阵已过时。按最终合同留下生成、参考图、有效输出格式、限制与失败清理的边界用例。 |
| 增强客户端和提示词分类测试 | 清除文字客户端、注册工厂和缓存、提示词组装、增强专有依赖和测试。将旧增强分支用例替换为直接传入提示词、参考图顺序、零文字模型请求及取消验收。保留仍用于图片操作的传输依赖。 |
| 仍有效的边界 | 参考图顺序和类型、第二张图报错、超限时零上游调用、文件名与实际 MIME、特殊字符 URI、响应无图片或被阻挡、取消、正常替换及符号链接。见 [边界集成测试](../../src/server/__tests__/requestBoundaries.int.test.ts) 和 [文件测试](../../src/business/__tests__/fileManager.test.ts)。Windows 跳过项应保有等价信号或纳入跨平台实测。 |
