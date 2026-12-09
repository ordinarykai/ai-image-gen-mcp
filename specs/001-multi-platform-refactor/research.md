# 研究：多平台生图服务重构

研究记录日期为 2026-12-10。模型能力按当前发布范围、官方接口合同及仓库中锁定的依赖核对。自定义端点的账户权限和模型实际可用性由部署方验证。

## 1. 实例配置与模型能力绑定

- **决定**。保留现有平台、凭证、端点和输出目录的环境变量名称，增加必填 `IMAGE_MODEL` 及可选 `IMAGE_MODEL_PROFILE`。后者把中转别名、ModelArk 推理端点 ID 或私有部署标识绑定到同平台已核验的能力。平台模块提供能力表，工具声明、配置校验及实际请求共享绑定结果。发送时保留 `IMAGE_MODEL`。
- **依据**。ModelArk 可在原生地址接受推理端点 ID。模型 ID 无法单独证明别名的尺寸、透明度或编辑能力。已识别模型和显式能力配置冲突可在本地检测。未知模型缺少显式配置时启动失败，并给出配置指引。[ModelArk 推理接入](https://docs.byteplus.com/en/docs/ModelArk/online-inference-flex)
- **其他方案**。按模型名前缀猜测能力会让中转别名和后续版本误用选项。启动时访问上游模型列表会引入远程依赖，且模型列表通常缺少所需能力矩阵。每次请求允许覆盖平台或模型会破坏实例绑定。

## 2. 原生参数和平台范围

| 平台 | 决定 | 依据和其他方案 |
| --- | --- | --- |
| OpenAI | 首轮能力配置覆盖现有 2.6 Flare 和 Sunburst。支持原生 `quality` 的 `auto`、`low`、`medium`、`high` 和这两个模型支持的 `xhigh`、`max`，部署省略时显式发 `auto`。保留 `imageSize` 与 `aspectRatio` 换算，按选定模型的尺寸、面积、对齐和透明规则校验。编辑用有序 multipart。 | 质量、模型和原生 `complexity` 是独立设置。当前范围由 `IMAGE_MODEL` 决定，`complexity` 由上游使用默认值。[OpenAI 图像提示指南](https://developers.openai.com/api/docs/guides/image-prompting?model=gpt-image-2.6) · [编辑接口](https://developers.openai.com/api/reference/resources/images/methods/edit) |
| Gemini | 首轮使用现有 `gemini-nano-banana-3` 的能力配置，保留 `v1beta :generateContent`。`GEMINI_THINKING_LEVEL` 使用 `minimal`、`medium`、`high`，默认 `medium`。使用所选模型的图像大小、宽高比、背景、生成格式和搜索字段。开启搜索时发送 `tools[].googleSearch.searchTypes` 的网页及图片搜索。保留严格小于 20,000,000 字节的本地内联请求上限。 | 文档区分 Developer API 与 Gemini Enterprise。Google SDK 3.8.0 的 `ImageConfig.outputMimeType` 和 `imageOutputOptions` 标记为 Gemini API 未支持。通过同一个 REST 方法发送 Developer API 新的 `generationConfig.responseFormat.image.mimeType`，本地捕获线上字段形状并做真实端点验证。继续使用 SDK 转换会增加丢弃新字段的风险，切换 Interactions 会改变兼容端点合同。[Gemini 图像生成](https://aistudio.google.com/docs/image-generation) · [GenerateContent](https://aistudio.google.com/api-reference/generate-content) |
| BytePlus Seedream | 首轮覆盖现有 `dola-seedream-5-0-pro-260628`。`SEEDREAM_OPTIMIZE_PROMPT_MODE` 支持 `standard`（默认）及 `fast`，作为同一次生图的 `optimize_prompt_options.mode`。使用 `size` 原生档位或校验后的明确像素尺寸，原生默认由上游选 2K。普通输出未指定格式时让上游选 JPEG。按 5.0 Pro 能力保留恰好一张带透明通道的 PNG 参考图时的原生透明输出。 | 5.0 Pro 支持与现有旧预设不同的原生尺寸和默认值。平台文档说明档位配合提示词时的建议性宽高比，以及请求合法像素尺寸时的原生约束。省略 5.0 Pro 未支持的 `sequential_image_generation`。PNG/JPEG 按模型和操作发送，透明设置采用 `background: "transparent"`。单独的文本扩写已由规格移除。[Seedream API](https://docs.byteplus.com/en/docs/modelark/image-generation-api) · [图像生成教程](https://docs.byteplus.com/en/docs/modelark/image-generation-tutorial) · [5.0 Pro](https://docs.byteplus.com/en/docs/modelark/seedream-5-0-pro) |

三种原生设置均由部署控制。测试覆盖明确默认值、用户覆盖、非法组合和其他平台原生变量误用。输出格式保持现有 PNG/JPEG 调用范围，并按已选平台验证，识别上游实际返回的受支持格式。模型已有的其他能力可通过独立配置在后续扩展。

## 3. 有界传输、解码和准入

- **决定**。保持 OpenAI SDK 的路由和错误类型，调用 `toStreamingFile` 给 multipart 提供已按有界文件读取验证的 Buffer，避免 `toFile` 的额外整图复制。Gemini 和 Seedream 在估算精确 Base64 膨胀后编码。三者均使用同一有界 `fetch`，认证请求禁用重定向和自动重试。检查实际解压后流字节，分别限制 JSON 和解码后的字节；上游错误依据状态映射并取消正文。选择带上限的队列、同时运行请求数和活动原始字节累计值。每个活动请求的编码、JSON、解码和暂存阶段都有上限。上限计数为工作负载控制，RSS 验收另行实测。
- **依据**。OpenAI SDK 可注入 `fetch`，7.67.0 的流式文件实现提供惰性 multipart。常规错误解析也会先读取正文，所以应用层事后检查来不及限制分配。SDK 的 `data:,` 本地能力探测无需向其他端点发送凭证。现有审计显示并发请求叠加、上传封装和响应解析是主要成本。[OpenAI 上传实现](https://github.com/openai/openai-node/blob/main/src/internal/uploads.ts) · [仓库审计](architecture-audit.md)
- **其他方案**。完全自写 OpenAI multipart 会重复 SDK 的既有合同。各平台独立计数难于保证实例总量。按 `Content-Length` 单独放行无法覆盖未知长度、错误声明或解压扩张。将全部请求串行执行会失去规格需要验证的真实并发。

## 4. 输出文件、取消和 MCP 交付

- **决定**。响应先验证严格 Base64、解码长度、实际格式以及容器边界，再使用现有同目录临时文件策略发布。原子重命名是提交点。重命名成功后保留完整文件。继续用标准 MCP `text` 内容中的 JSON 承载本地 `file:` URI 和少量元数据，按序列化后的完整 `CallToolResult` 计算 2 KiB 上限。失败使用固定代码、摘要和建议。
- **依据**。本地文件由调用者通过文件引用访问，工具无需用 MCP 资源读取机制返回任何图像。一次实际取消可能没有工具结果。文件写入取消为尽力而为，因此需要明确提交点并等待清理之后归还准入容量。[MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [MCP Cancellation](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation) · [Node 文件 API](https://nodejs.org/api/fs.html)
- **其他方案**。`resource_link` 适用于服务端可以通过 MCP 读取的资源，增加此能力超出本轮文件交付。重复返回文本和结构化对象会消耗额外预算。只检查文件签名会放行部分截断图片。完整像素解码会增加新的内存开销，采用有界容器结构校验。

## 5. 性能复测与宿主验收

- **决定**。现有审计数字用于定位，正式比较按同机器、Node 22.23.4、本地回环模拟、合法且固定的图片输入及同一采集方法重建 `acdacd4` 基线。关闭旧版增强，使用相同模型和操作，比较单次、四次并发和冷启动，记录 RSS 与延迟指标。将搜索、透明格式和可选 Skill 的真实宿主验证记录为独立结果。
- **依据**。现有审计使用 Node 25.8.2 和签名加填充样本。新版的结构校验需要合法图片。独立的模拟上游与进程级 RSS 可排除网络与测试进程干扰。[架构和性能审计](architecture-audit.md)
- **其他方案**。直接把新版本与历史数字比较会混用运行时和夹具。只做单次采样难以区分启动抖动和改动效果。用公网调用做性能门槛会让网络抖动主导结果。
