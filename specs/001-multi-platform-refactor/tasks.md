---
description: 多平台生图服务重构的实施任务
---

# 实施任务：多平台生图服务重构

**设计输入** [plan.md](plan.md)、[spec.md](spec.md)、[data-model.md](data-model.md)、[research.md](research.md)、[验证指南](quickstart.md)及[配置](contracts/configuration.md)、[工具](contracts/generate-image.md)、[适配器](contracts/provider-adapter.md)合同。

**执行约定** 路径相对于仓库根目录。`[P]` 标记在所列前置任务完成后可同时进行的任务。每个故事先添加或更新合同与回归用例，再改实现。平台分批迁移期间保留尚在使用的内部类型，迁移完毕后由 T030 清理。涉及真实端点和宿主的验收按验证指南记录。

## Phase 1 — 准备

- [x] T001 按 `.nvmrc` 和 `package.json` 确认 Node 22.23.4 与指定 pnpm，执行 `pnpm install --frozen-lockfile`，以 `pnpm-lock.yaml` 构建并记录 `pnpm run check:all` 的变更前结果。确认可读取 [验证指南](quickstart.md) 指定的性能基线 `acdacd4`。
- [x] T002 复用 `src/tests/helpers/inspect.ts` 的结果读取助手，在 `src/tests/helpers/imageFixtures.ts` 准备合法且可重复生成的 PNG、带 alpha 的 PNG、JPEG、WebP 和截断变体，供结构、文件与模拟 HTTP 回归使用。

## Phase 2 — 公共基础

- [X] T003 在 `src/api/imageClient.ts`、`src/types/image.ts` 和 `src/types/mcp.ts` 定义平台合同、能力与经校验的任务类型。明确预检、执行与单图归一化的交接，使用平台模块持有的规则。类型对应 `data-model.md` 中的 `ModelCapabilities.文生图`、`ModelCapabilities.编辑操作`、`ModelCapabilities.参考图计数及 MIME`、`ModelCapabilities.输入和响应上限`、`ModelCapabilities.尺寸及比例`、`ModelCapabilities.格式`、`ModelCapabilities.背景`、`ModelCapabilities.搜索`、`ModelCapabilities.原生配置默认值`、`ImageProvider.平台标识`、`ImageProvider.配置校验`、`ImageProvider.能力解析`、`ImageProvider.操作校验`、`ImageProvider.图像请求和归一化`、`ImageProvider.错误分类`、`ResolvedImageJob.配置绑定`、`ResolvedImageJob.prompt`、`ResolvedImageJob.操作`、`ResolvedImageJob.原生参数`、`ResolvedImageJob.有序引用`、`ResolvedImageJob.输出计划` 和 `ResolvedImageJob.AbortSignal`。
- [X] T004 [P] 在 `src/utils/config.ts` 按[配置合同](contracts/configuration.md)读取公共变量、验证本地端点形状和输出目录、识别存在但值为空的废弃环境变量并生成迁移指引。把平台原生解析和能力绑定交给注册项。实现 `data-model.md` 中 `InstanceConfig.provider`、`InstanceConfig.model`、`InstanceConfig.apiKey`、`InstanceConfig.baseUrl` 和 `InstanceConfig.outputDir` 的公共配置边界。
- [X] T005 [P] 在 `src/api/imageTransport.ts`、`src/api/errorClassification.ts` 和 `src/utils/mimeUtils.ts` 实现共享图像 HTTP 和归一化边界。按计划使用实际解压流计数、状态错误映射、严格 Base64 与精确解码长度检查、PNG/JPEG/WebP 容器完整性验证和格式核对。全程传递同一取消信号，关闭重定向与重试，取消或关闭未消费的流。区分上游状态和响应内容错误。实现 `data-model.md` 中的 `NormalizedImage.一张图的有界字节` 和 `NormalizedImage.已辨识的 MIME`。
- [X] T006 [P] 在 `src/business/responseBuilder.ts`、`src/server/errorHandler.ts` 和 `src/utils/errors.ts` 构造[工具合同](contracts/generate-image.md)规定的单条文本结果，以整个 `CallToolResult` 的 UTF-8 字节数校验成功与失败返回。按候选 URI 预留耗时位数，发布前复核实际结果。固定错误文案和可公开上下文，提供通用错误兜底。实现 `data-model.md` 中的 `PublishedImage.fileUri`、`PublishedImage.fileName`、`PublishedImage.mimeType`、`PublishedImage.provider`、`PublishedImage.model`、`PublishedImage.processingTime`、`PublicError.code`、`PublicError.message`、`PublicError.suggestion` 和 `PublicError.details`。
- [X] T007 [P] 在 `src/business/fileManager.ts` 及 `src/utils/security.ts` 复用文件名清理和同目录原子保存，实现输出计划、独占暂存、提交前结果校验及取消检查、失败清理和正常文件替换。以原子重命名作为提交点，保留提交完成后的文件，并按现有策略处理既有符号链接、目录和不安全路径。落实 `data-model.md` 中的 `ResolvedImageJob.输出计划`、`PublishedImage.fileName` 和 `PublishedImage.mimeType`。
- [X] T008 [P] 在 `src/business/requestBudget.ts` 实现[计划](plan.md)及数据模型的在途名额、FIFO 元数据等待、活动请求数、参考字节租约和总截止时间，区分排队取消、活动取消、超时及 `BUSY`。以关闭流、句柄并清理完成作为释放租约的条件。实现 `data-model.md` 中的 `ImageBudget.已接收工作数`、`ImageBudget.等待顺序`、`ImageBudget.活动数量`、`ImageBudget.活动原始参考字节` 和 `ImageBudget.请求截止时间`。
- [X] T009 在 `src/server/imageProviderRegistry.ts` 组合平台定义，提供生产注册项和测试注入共用的绑定入口。校验已知模型与显式配置的一致性、未知别名所绑定的同平台能力配置以及其他平台原生变量误用。将凭证与端点锁定到该实例。列工具时只读取能力，执行时惰性加载所绑定的传输。实现 `data-model.md` 中的 `InstanceConfig.provider`、`InstanceConfig.model`、`InstanceConfig.capabilityProfile`、`InstanceConfig.apiKey`、`InstanceConfig.baseUrl`、`InstanceConfig.nativeOptions`、`ImageProvider.平台标识`、`ImageProvider.配置校验` 和 `ImageProvider.能力解析`。依赖 T004。

## Phase 3 — US1 配置模型后生成图片（P1，MVP）

**目标** 通过 stdio 使用部署时绑定的 OpenAI 模型完成文生图，支持原生质量配置并拒绝旧覆盖。

**独立验收** 使用模拟 OpenAI 端点运行真实 stdio 子进程。缺失或空模型、错误配置和旧覆盖均产生零上游请求。逐一验证省略时的 `auto` 和合同中的全部原生质量取值，检查网关别名在上游原样使用，并打开成功返回的文件 URI。

- [X] T010 [P] [US1] 更新 `src/utils/__tests__/config.test.ts` 和 `src/__tests__/index.test.ts`，覆盖配置合同中的模型缺失或空白、模型标识字节边界、别名和配置冲突、无效端点、凭证、旧环境变量与其他平台原生变量。验证启动非零退出及简短 stderr、stdout 只走 MCP、`tools/list` 无须加载 OpenAI SDK。
- [X] T011 [P] [US1] 将 `src/api/__tests__/openaiImageClient.test.ts` 迁到 `src/api/openai/__tests__/openaiImageClient.test.ts`。以本地 HTTP 捕获确认六种原生质量和省略策略、别名仍为实际上游模型、生成路径及认证、默认尺寸与原生选项校验。保留适用于后续编辑的回归夹具。
- [X] T012 [P] [US1] 更新 `src/server/__tests__/mcpServer.test.ts`，验证所绑定能力生成 `tools/list` schema，直接提交旧 `model`、`provider`、`quality` 或未知字段均短错且零上游请求，成功响应只包含合同规定的文件引用与元数据。将旧的会话切换和跨平台缓存断言替换为实例绑定回归。
- [X] T013 [US1] 在 `src/business/inputValidator.ts` 实现[工具合同](contracts/generate-image.md)的严格公开参数及迁移校验，从绑定能力生成 schema 与运行校验所需参数规则。校验选项组合和扩展名偏好，保留原始提示词。实现 `data-model.md` 中的 `GenerateImageRequest.prompt`、`GenerateImageRequest.fileName`、`GenerateImageRequest.inputImagePaths`、`GenerateImageRequest.imageSize`、`GenerateImageRequest.aspectRatio`、`GenerateImageRequest.transparentBackground`、`GenerateImageRequest.outputFormat` 和 `GenerateImageRequest.useGoogleSearch`。T012 先落地。
- [X] T014 [US1] 在 `src/api/openai/capabilities.ts` 定义 Flare、Sunburst 能力和部署原生质量。将 `src/api/openaiImageClient.ts` 移到 `src/api/openai/openaiImageClient.ts`，接入配置模型、结构化生成请求和共享 HTTP、错误及图像归一化。SDK 使用自定义 `fetch`，禁止重试与重定向，保留本地 `data:,` 探测。按能力计算尺寸、透明和输出格式。实现 `data-model.md` 中 OpenAI 的 `ModelCapabilities.文生图`、`ModelCapabilities.尺寸及比例`、`ModelCapabilities.格式`、`ModelCapabilities.背景`、`ModelCapabilities.原生配置默认值`、`InstanceConfig.nativeOptions`、`ImageProvider.操作校验`、`ImageProvider.图像请求和归一化` 和 `ImageProvider.错误分类`。T011 先落地。
- [X] T015 [US1] 在 `src/server/imageProviderRegistry.ts` 注册 OpenAI，在 `src/server-main.ts` 完成启动绑定，在 `src/server/mcpServer.ts` 串接公开校验、准入、单次图像执行、返回预检与原子发布。文生图直接传入用户提示词。移除请求级路由、跨平台缓存和 MCP 工具的通用质量入口。落实 `data-model.md` 中的 `ResolvedImageJob.配置绑定`、`ResolvedImageJob.prompt`、`ResolvedImageJob.操作`、`ResolvedImageJob.原生参数` 和 `ResolvedImageJob.AbortSignal`。完成 T010–T014 后跑本故事配置、OpenAI 合同与 stdio 检查。

## Phase 4 — US2 在资源预算内获取结果（P1）

**目标** 在共同的输入、上游响应和并发预算内生成或编辑。完整图片通过原子发布交付，可修正的失败有简短诊断。

**独立验收** 用模拟上游和有效参考图执行成功、超限、并发、取消、超时与写入失败，检查上游调用次数、并发状态、最终文件和临时文件。测试长路径、大图及超长上游错误，成功和失败的完整 MCP 返回均不超过 2 KiB。资源改进以独立进程复测。

- [X] T016 [P] [US2] 更新 `src/business/__tests__/fileManager.test.ts` 和 `src/api/__tests__/inputImages.test.ts`，覆盖第二张图缺失、单图和请求总量边界、混合 MIME、等待期间替换或改变文件大小、增长及短读、透明输入检查、UTF-8 JSON 与 Base64 估算。
- [X] T017 [P] [US2] 新增 `src/business/__tests__/requestBudget.test.ts`，验证按活动数和字节准入、两个小任务可同时活动、FIFO、等待队列满、等待取消、总超时和资源清理后归还容量。覆盖预算边界和暂存失败之后仍可执行下一条请求。
- [X] T018 [P] [US2] 在 `src/server/__tests__/requestBoundaries.int.test.ts` 使用经 T009 注入的可编辑模拟适配器，配合 `src/business/__tests__/responseBuilder.test.ts` 覆盖上游缺图、截断容器、畸形 Base64、MIME 冲突、错误或缺失 `Content-Length`、分块超限、解压后超限及超长诊断。校验完整 MCP 返回字节数及敏感内容缺失。保留 Unicode 路径、正常覆盖和符号链接场景，加入长 URI、写入失败、MCP 取消、临时文件清理及旧文件保留断言。
- [X] T019 [US2] 在 `src/business/fileManager.ts` 和 `src/types/image.ts` 实现有序参考图元数据预检与获准后的固定预算读取。使用打开句柄记录身份及大小，准入后重新打开并核对身份、大小、实际 MIME、必要的 alpha 信息和 EOF，关闭所有句柄。实现 `data-model.md` 中的 `ReferenceDescriptor.输入序号`、`ReferenceDescriptor.绝对路径`、`ReferenceDescriptor.允许的 MIME`、`ReferenceDescriptor.文件身份`、`ReferenceDescriptor.byteLength` 和 `ResolvedImageJob.有序引用`。T016 先落地。
- [X] T020 [US2] 在 `src/api/inputImages.ts` 复用并调整 `measureInlineImageRequest`，允许基于描述符在读图和编码之前按真实 UTF-8 信封估算内联请求大小。把平台参考图限制交给绑定的能力和平台适配器，移除公共模块的平台分支。落实 `data-model.md` 中的 `ReferenceDescriptor.byteLength`、`ModelCapabilities.参考图计数及 MIME` 和 `ModelCapabilities.输入和响应上限`。依赖 T019。
- [X] T021 [US2] 在 `src/server/mcpServer.ts` 完成从在途名额、文件和 URI 预检、元数据等待、双预算准入、有序读取、执行到清理的生命周期。将选项和已知预算冲突挡在大块分配及上游调用之前。输出超限、写入失败、排队取消、上游取消和 MCP 通知按合同结束。为基准提供队列等待观测点。落实 `data-model.md` 中的 `ResolvedImageJob.有序引用`、`ResolvedImageJob.输出计划`、`ResolvedImageJob.AbortSignal`、`ImageBudget.活动原始参考字节` 和 `ImageBudget.请求截止时间`。完成 T016–T020 后，先以可编辑的模拟适配器验证公共生命周期，再用 T025 的 OpenAI 编辑路径复跑现有 HTTP 取消回归。
- [X] T022 [P] [US2] 在 `src/tests/measureImageMcp.mjs` 按[验证指南](quickstart.md)实现双构建入口的独立 MCP 子进程基准，生成合法固定 PNG，回环上游完整消费 multipart。记录单次及四次并发编辑、冷启动、子进程 RSS、成功数、排队、总耗时、p50/p95、版本和夹具哈希，保留原始样本，以审计版队列指标不可用的约定输出结果。正式复测见 T040。

## Phase 5 — US4 用准备好的提示词生成或编辑（P1）

**目标** 三个平台都支持直接提交提示词、单图和有序多图编辑，并按模型能力应用原生选项。

**独立验收** 对三个模拟 HTTP 端点各跑文生图、单图与多图编辑，检查端点路径、认证、模型、提示词、参考顺序和实际文件。每次成功恰有一次图像请求和零次独立文字请求。检查 Skill 指定文案及参考图分工示例、Gemini 搜索与显式格式、Seedream alpha 编辑，以及旧增强字段前置拒绝。

- [X] T023 [P] [US4] 扩展 `src/api/openai/__tests__/openaiImageClient.test.ts`，将 `src/api/__tests__/geminiClient.test.ts` 和 `src/api/__tests__/seedreamImageClient.test.ts` 迁至 `src/api/gemini/__tests__/geminiClient.test.ts` 和 `src/api/seedream/__tests__/seedreamImageClient.test.ts`。验证有序参考图及平台各自的尺寸、格式、透明、搜索、原生默认和覆盖。对 Gemini 核对 REST 字段和内联上限，对 Seedream 核对精确像素、比例提示、PNG alpha 和 JPEG 冲突。
- [X] T024 [P] [US4] 更新 `src/server/__tests__/byteplusSeedreamProvider.int.test.ts`、`src/server/__tests__/requestBoundaries.int.test.ts` 和 `src/business/__tests__/inputValidator.test.ts`。把三平台用例接入回环 HTTP 矩阵，核对自定义路径、认证头、配置模型、单次图像调用、零文字调用和文件。验证逐字文案、参考图分工、无 Skill 直接调用、旧增强参数零上游请求。
- [X] T025 [P] [US4] 在 `src/api/openai/openaiImageClient.ts` 和 `src/api/openai/capabilities.ts` 实现有序 multipart 单图及多图编辑。复用获准读取的 Buffer，经 SDK `toStreamingFile` 提交，传递取消信号。按所选模型检查尺寸、格式和透明规则。实现 `data-model.md` 中 OpenAI 的 `ModelCapabilities.编辑操作`、`ModelCapabilities.参考图计数及 MIME` 和 `ResolvedImageJob.有序引用`。T023、T024 先落地。
- [X] T026 [P] [US4] 将 `src/api/geminiClient.ts`、`src/api/geminiRequest.ts`、`src/api/geminiImageResponse.ts` 移入 `src/api/gemini/geminiClient.ts`、`src/api/gemini/geminiRequest.ts`、`src/api/gemini/geminiImageResponse.ts`。在 `src/api/gemini/capabilities.ts` 定义模型能力和原生思考设置，以共享 HTTP 边界实现 `v1beta :generateContent`、有序内联输入、格式和搜索字段，以及单图响应和阻止状态处理。落实合同的内联请求上限。实现 `data-model.md` 中 Gemini 的 `InstanceConfig.nativeOptions`、`ModelCapabilities.编辑操作`、`ModelCapabilities.参考图计数及 MIME`、`ModelCapabilities.输入和响应上限`、`ModelCapabilities.尺寸及比例`、`ModelCapabilities.格式`、`ModelCapabilities.背景`、`ModelCapabilities.搜索` 和 `ModelCapabilities.原生配置默认值`。T023、T024 先落地。
- [X] T027 [P] [US4] 将 `src/api/seedreamImageClient.ts` 移至 `src/api/seedream/seedreamImageClient.ts`，在 `src/api/seedream/capabilities.ts` 定义 5.0 Pro 能力和原生优化设置。发送 ModelArk 单图或有序数组、尺寸或精确像素、建议性比例、实际格式和支持的 alpha 编辑，使用共享 HTTP 边界归一化单图。落实 `data-model.md` 中 Seedream 的 `InstanceConfig.nativeOptions`、`ModelCapabilities.编辑操作`、`ModelCapabilities.参考图计数及 MIME`、`ModelCapabilities.尺寸及比例`、`ModelCapabilities.格式`、`ModelCapabilities.背景`、`ModelCapabilities.原生配置默认值` 和 `ResolvedImageJob.prompt`。T023、T024 先落地。
- [X] T028 [US4] 在 `src/server/imageProviderRegistry.ts` 注册 Gemini 与 Seedream，在 `src/server/mcpServer.ts` 用绑定能力驱动三平台的工具声明、请求校验、预检和执行，在 `src/business/inputValidator.ts` 为 `purpose`、`category`、`blendImages`、`maintainCharacterConsistency`、`useWorldKnowledge` 保留短迁移诊断。实现 `data-model.md` 中的 `GenerateImageRequest.prompt`、`ResolvedImageJob.配置绑定`、`ResolvedImageJob.操作`、`ResolvedImageJob.原生参数` 和 `ResolvedImageJob.有序引用`。完成 T025–T027 后用三平台回环矩阵与现有 HTTP 取消用例验收。
- [X] T029 [P] [US4] 在 `README.md` 写明直接调用与可选的 image-prompt-guide 安装和使用流程，包含保留引号内画面文案的生成示例、有主图与风格参考图分工的局部编辑示例及无 Skill 的最小调用。按[验证指南](quickstart.md)与 T024 的模拟流程核对。
- [X] T030 [US4] 在 T028 后删除 `src/business/structuredPromptGenerator.ts`、`src/api/textClient.ts`、`src/api/geminiTextClient.ts`、`src/api/openaiTextClient.ts`、`src/api/openaiCompatibleText.ts`、`src/api/seedreamTextClient.ts` 和对应专属测试 `src/business/__tests__/structuredPromptGenerator.test.ts`、`src/api/__tests__/geminiTextClient.test.ts`、`src/api/__tests__/openaiTextClient.test.ts`、`src/api/__tests__/seedreamTextClient.test.ts`。从 `src/types/mcp.ts`、`src/api/imageClient.ts` 和 `src/utils/config.ts` 清除旧增强类型、回退元数据及通用质量状态。删除 `src/server/__tests__/mcpServer.test.ts` 中旧增强的专属断言，保留替代行为及迁移诊断的回归。

## Phase 6 — US3 维护现有平台并接入新平台（P2）

**目标** 通过同一注册边界接入具有不同配置、能力和返回形式的测试平台，提供三个发布平台各自的配置与排错指南。

**独立验收** 通过相同注册流程绑定仅测试使用的 URL 返回平台。验证模型和原生默认、合法下载与文件交付，以及选项不支持、下载目标不许访问、超限和畸形响应。再跑三个生产平台矩阵，并从 README 的各平台入口完成配置演练。

- [X] T031 [P] [US3] 在 `src/server/__tests__/providerAdapter.int.test.ts` 编写适配器合同用例，通过 T009 的注册入口验证独有原生默认与覆盖、无效配置、能力差异、URL 下载和文件发布。模拟未授权下载目标、超限及畸形内容，观察下载端点未收到图像请求凭证。验收引用 [适配器合同](contracts/provider-adapter.md)。
- [X] T032 [P] [US3] 编写 `docs/providers/openai.md`，覆盖凭证、自定义 `/v1` 地址、显式模型和别名配置、原生质量取值与 `auto`、尺寸和比例约束、PNG 透明、multipart 编辑及常见错误。用 `src/api/openai/capabilities.ts` 与配置合同核对。
- [X] T033 [P] [US3] 编写 `docs/providers/gemini.md`，覆盖凭证、Developer API 及兼容端点、显式模型、思考级别和省略行为、联网、尺寸、透明、输出格式和内联限制，给出常见错误及目标端点验收。用 `src/api/gemini/capabilities.ts` 核对。
- [X] T034 [P] [US3] 编写 `docs/providers/seedream.md`，覆盖区域端点、凭证、显式模型或 ModelArk 推理端点 ID、原生优化默认、2K 与 JPEG 省略行为、精确尺寸与建议性比例、透明编辑及常见错误。用 `src/api/seedream/capabilities.ts` 核对。
- [X] T035 [US3] 在 `src/tests/helpers/urlImageProvider.ts` 实现测试专用适配器。用所选模型能力声明测试原生选项及默认，通过同一流程获取模拟短期 URL。仅下载测试配置显式允许的同源 HTTP 地址，下载请求去掉图像 API 凭证，并复用 `src/api/imageTransport.ts` 中的有界读取、取消和二进制归一化。实现 `data-model.md` 中的 `ImageProvider.图像请求和归一化` 与 `NormalizedImage.一张图的有界字节`。T031 先落地，完成后复跑 T028 的三平台矩阵。
- [X] T036 [US3] 在 `README.md` 链接 `docs/providers/openai.md`、`docs/providers/gemini.md` 和 `docs/providers/seedream.md`，保留简明的安装、必填配置、单实例绑定和最小运行示例。完成 T029、T032–T034 后从 README 演练三个入口。

## Phase 7 — 清理与整体验收

- [X] T037 [P] 从 `src/index.ts`、`src/__tests__/index.test.ts` 和 `src/types/mcp.ts` 清除旧 `skills` CLI 分支、已废弃的库导出、未生效的 `defaultOutputDir` 与相应旧断言。保留 CLI 入口、惰性加载和真实 stdio 回归。
- [X] T038 [P] 更新 `server.json` 的模型、凭证、能力配置和原生环境变量说明，移除旧增强和通用质量选项及宣传，核对发布清单与 `README.md`、配置合同和实际 MCP 能力一致。
- [X] T039 在 `package.json`、`pnpm-lock.yaml` 和 `knip.json` 核对旧入口与依赖引用，移除仅用于废弃实现的依赖、关键字和配置例外。Gemini REST 迁移后核对旧 SDK 引用。按 `package.json` 执行 `pnpm run check:all`，并按[验证指南](quickstart.md)复核三平台、扩展平台、文件边界、旧入口迁移和发布文档。依赖 T030、T035–T038。
- [X] T040 [P] 用 `src/tests/measureImageMcp.mjs` 按 `specs/001-multi-platform-refactor/quickstart.md` 重建 `acdacd4` 基线并比较当前构建。在同一 Node 22.23.4 及同样机器、回环端点、合法夹具下验证全部请求成功、单次峰值 RSS 不升高、四次并发峰值 RSS 至多为基线的 80%、冷启动中位数至多为基线的 110%。保留原始样本与测量结论。依赖 T022、T025 和 T039。
- [X] T041 [P] 按 `specs/001-multi-platform-refactor/quickstart.md` 在可用凭证、真实端点及目标 MCP 宿主下演练 `README.md` 的直接调用、Skill 文案、按序参考图编辑和文件打开。核对 OpenAI multipart、Gemini 搜索及 PNG/JPEG、Seedream alpha 编辑，并记录所测端点和宿主。按验证指南将因缺少凭证或宿主而无法执行的真实验收标为待验证。依赖 T036 和 T039。可在另一台机器上与 T040 同时进行。

## 依赖与执行顺序

```text
准备 → 公共基础 → US1 显式模型 → US2 资源边界 → US4 三平台工作流 → US3 接入及文档 → 整体验收 → Phase 8 收敛
                                        └─ 独立基准脚本 ───────────────────────────→ 性能复测
```

- **US1** 基于公共合同、共享边界与注册入口，形成可通过 stdio 独立验证的 OpenAI 文生图。
- **US2** 复用 US1 的工具入口和共享边界，以测试适配器独立验证编辑生命周期。OpenAI HTTP 编辑取消回归在 T025 接通后复跑。
- **US4** 复用 US1 的实例绑定和 US2 的有序读取及预算工作流。三平台适配器可在合同用例准备好后独立迁移。
- **US3** 基于 T009 的注册入口及 US2 的共享工作流。扩展用例可以独立运行。三平台矩阵回归与平台文档以 US4 为前置。
- **整体验收** 综合验证 FR-001–FR-013 和 SC-001–SC-006。真实端点结果与回环验收及性能数据分别记录。
- **Phase 8 收敛** 按章程 III 复核并清除前序阶段遗留的废弃兼容层（T042–T044），保留迁移拒绝回归；依赖 T030、T035–T041 的产出，串行执行。

### 各故事的并行示例

| 故事 | 同时执行的任务 | 汇合点 |
| --- | --- | --- |
| US1 | T010 配置与 stdio、T011 OpenAI 合同、T012 MCP 合同 | T015 接通流程 |
| US2 | T016 文件与内联、T017 准入、T018 结果与故障。T022 可在合同确定后独立编写 | T021 联调，T040 正式复测 |
| US4 | T023 平台合同与 T024 工具矩阵可同时进行。随后同时迁移 T025 OpenAI、T026 Gemini、T027 Seedream | T028 三平台接线 |
| US3 | T031 测试平台合同、T032 OpenAI 指南、T033 Gemini 指南、T034 Seedream 指南 | T035 扩展回归，T036 README 入口 |

Phase 8 为串行收敛阶段，不参与故事并行；汇合点为 T042–T044 的清理与迁移诊断回归。

## 实施策略

1. 完成准备和公共基础，交付 US1 的 OpenAI 文生图 MVP。执行 US1 的独立验收。
2. 接通 US2 的编辑预检、并发和失败生命周期。验证公共工作流后完成 US4 的三平台支持和提示词迁移，复跑 HTTP 编辑取消场景。
3. 完成 US3 的测试平台和文档，清理发布面。用现有质量检查、独立基准和可运行的真实端点场景完成整体验收。
4. 以 Phase 8 收敛复核章程 III，清除遗留的通用质量与提示词增强兼容层及无效导出，保留迁移诊断回归，完成最终工件对齐。

## Phase 8: Convergence

- [X] T042 CRITICAL: 删除遗留的通用质量与提示词增强兼容层及只验证旧行为的测试，包括 `src/types/mcp.ts` 中的 `IMAGE_QUALITY_VALUES`、`ImageQuality`、`IMAGE_CATEGORY_VALUES`、`ImageCategory`、`GenerateImageParams` 旧字段，`src/utils/config.ts` 中的 `Config.skipPromptEnhancement`、`Config.imageQuality`、`isImageQuality`、`DEFAULT_CONFIG.imageQuality`、`validateConfig`、`getConfig`、`validateProviderCredentials`（保留生产路径 `readInstanceConfig` 与 `LEGACY_IMAGE_SETTINGS` 迁移诊断），`src/business/inputValidator.ts` 中的旧 `validateGenerateImageParams`，以及 `src/utils/__tests__/config.test.ts` 与 `src/business/__tests__/inputValidator.test.ts` 中只断言旧入口被接受或校验的用例；`FIELD_MIGRATIONS` 的迁移拒绝回归须保留 per Constitution III (contradicts)
- [X] T043 清除 T037 未完成的废弃库导出与无效配置：从 `src/index.ts` 移除 `createMCPServer`、`MCPServerImpl`、`MCPServerConfig` 的库级导出与已退休的 `skills` CLI 分支，从 `src/types/mcp.ts` 和 `src/server/mcpServer.ts` 移除未生效的 `defaultOutputDir`，并删除 `src/__tests__/index.test.ts` 中对应的旧分支断言，保留 CLI 入口、惰性加载与真实 stdio 回归 per FR-011 (partial)
- [X] T044 从 `package.json` 的 `keywords` 移除已废弃的 `prompt-enhancement` 关键字，核对 `README.md` 与 `server.json` 无同类残留 per FR-011 (partial)

## Phase 9: Convergence

- [X] T045 CRITICAL — 将 `src/server/mcpServer.ts` 的上游状态、输出预检、文件发布失败和未知异常统一交给 `src/server/errorHandler.ts` 及 `src/business/responseBuilder.ts` 的有界错误路径。保留鉴权、限流、响应、输入与 `FILE_WRITE_FAILED` 分类及 MCP 取消语义。用实际暂存或重命名失败与长异常测试验证错误返回不超过 2 KiB 且不含原始错误或提示词 per Constitution IV / FR-009 / FR-010 / SC-003 / T006 / T018 (contradicts)
- [X] T046 CRITICAL — 在 `src/api/gemini/geminiImageResponse.ts` 与 `src/api/gemini/geminiClient.ts` 选取唯一有效的内联图像，复用严格 Base64、解码前长度和声明 MIME 校验。覆盖无图、多图、畸形编码、超限、声明类型与实际内容冲突及无文件发布 per Constitution IV / US2/AC3 / T005 / T026 (contradicts)
- [X] T047 CRITICAL — 在 `src/server/mcpServer.ts` 与适配器契约中将可从选项及描述符确定的校验移到准入和读图前，执行模型单文件与请求总量上限。在 Gemini 模块复用真实请求构造器计算完整 UTF-8 JSON 信封及逐图 Base64 长度，并验证临界值在分配或发送前得到处理 per Constitution IV / FR-008 / US2/AC2 / T020 / T021 (contradicts)
- [X] T048 CRITICAL — 将请求截止信号传入 `src/business/fileManager.ts` 的参考图预检及读图，在逐图和分块读取间检查取消或超时。复核预检选定的 MIME、文件身份、实际长度和 EOF，拒绝短读或格式变化，验证句柄关闭、租约归还及无未完成输出 per Constitution IV / FR-010 / US2/AC3 / T019 / T021 (contradicts)
- [X] T049 CRITICAL — 由已注册的平台定义提供原生环境变量归属，保留生产实例对其他平台变量的前置拒绝。集中 `src/server/mcpServer.ts` 与 `src/business/inputValidator.ts` 重复的公开选项及格式规则，统一 Seedream 像素约束和 Gemini 思考值映射，复用已有共享字节上限 per Constitution I / FR-005 / T009 / T013 (contradicts)
- [X] T050 CRITICAL — 清理 `src/business/fileManager.ts` 与 `src/api/inputImages.ts` 中仅旧测试调用的 `readInputImage`、`saveImage`、`validateInputImages` 和关联平台限制。将有效的格式、大小及保存回归移到生产预检、读取和发布入口，保留迁移拒绝回归 per Constitution III / FR-011 / SC-005 / T019 / T020 / T039 (contradicts)
- [X] T051 CRITICAL — 恢复 `src/tests/measureImageMcp.mjs` 的双版本基准复现能力，分别传入基线旧配置与候选显式模型，生成八张可解码的 2 MiB 参考图并记录其哈希，从候选准入路径观测实际排队时间。使用计划规定的 Node 22.23.4 同条件重跑阈值，保存原始样本、成功数、等候、耗时和结论 per Constitution IV / SC-004 / T021 / T022 / T040 (contradicts)
- [X] T052 CRITICAL — 在 `README.md` 的 Skill 流程补充可调用的局部编辑示例，明确主图、风格参考图和需保留的细节。在 `docs/providers/openai.md`、`docs/providers/gemini.md`、`docs/providers/seedream.md` 加入使用各自配置的最小调用，核对允许选项和省略行为 per Constitution V / FR-012 / US3/AC3 / T029 / T032–T036 (contradicts)
- [X] T053 在 `src/api/seedream/capabilities.ts` 与 `src/api/seedream/seedreamImageClient.ts` 检查精确像素与显式比例是否一致，提前拒绝可从操作、参考图数量或扩展名判断的透明编辑冲突。读取后将无 alpha 的 PNG 分类为输入错误，验证失败时上游零调用 per FR-007 / US4/AC6 / T027 (partial)
- [X] T054 在 `src/server/mcpServer.ts` 及平台结果归一化边界应用绑定操作的 `responseMimeTypes`，对显式 PNG/JPEG 及透明编辑落实实际上游输出契约。验证 JPEG-only 模型、显式格式冲突与透明输出，有误时不发布文件 per FR-007 / US4/AC6 / T025–T028 (partial)
- [X] T055 扩展 `src/server/__tests__/byteplusSeedreamProvider.int.test.ts` 与 `src/__tests__/openaiStdio.test.ts` 的回环验收，让三个发布平台各覆盖文生图、单图及有序多图编辑。验证自定义端点、凭证、模型、文案、参考分工、单次图像请求、零文字请求、保存文件和旧增强参数零请求拒绝 per SC-006 / US4/AC1 / US4/AC2 / US4/AC7 / T024 (partial)
- [X] T056 在 `src/tests/helpers/urlImageProvider.ts` 与 `src/server/__tests__/providerAdapter.int.test.ts` 验证测试平台原生默认、覆盖和错误配置。限制下载为明确授权的同源 HTTP 地址，验证图像请求与下载的凭证隔离，并覆盖不支持选项、超限、畸形下载及无输出 per SC-002 / US3/AC1 / T031 / T035 (partial)

## Phase 10: Convergence

- [X] T057 CRITICAL — 移除 `src/server/errorHandler.ts` 和 `src/business/responseBuilder.ts` 中仅旧测试调用的 `handleError`、`wrapWithResultType` 和 `buildErrorResponse`，以及 `src/utils/errors.ts`、`src/types/mcp.ts`、`src/utils/security.ts`、`src/utils/mimeUtils.ts` 中对应的废弃 Gemini 错误与模型常量、旧路径白名单及 MIME 归一化回退。清理专属测试，保留现行的有界错误、文件名清理、参考图和迁移拒绝回归 per Constitution III / FR-011 / SC-005 / T045 / T050 (contradicts)
- [X] T058 CRITICAL — 让 `src/api/openai/capabilities.ts` 与 `src/api/openai/openaiImageClient.ts` 共用原生质量枚举，让 Seedream 请求使用其能力配置绑定的优化默认值，并在 `src/utils/mimeUtils.ts`、`src/business/inputValidator.ts` 和 `src/business/fileManager.ts` 共用公开输出格式、MIME 与扩展名映射。验证列工具、校验、上游参数和落盘格式一致 per Constitution I / FR-005 / T013 / T049 (contradicts)
- [X] T059 CRITICAL — 在 `src/utils/mimeUtils.ts` 和 `src/api/imageTransport.ts` 为 PNG 增加有界的图像数据完整性校验，拒绝容器外观完整但像素数据无法解码的响应。覆盖不完整压缩数据、合法 PNG、资源上限和回环请求失败时无文件发布，并按计划复核图像处理性能 per FR-008 / FR-010 / US2/AC3 / T005 / T018 (contradicts)
- [X] T060 HIGH — 在 `src/api/gemini/geminiRequest.ts` 及相关预检路径落实小于 20,000,000 字节的完整 UTF-8 JSON 上限。回归 19,999,999、20,000,000 和 20,000,001 字节，验证后两者在读图、编码和上游调用前拒绝 per FR-008 / US2/AC2 / T026 / T047 (partial)
- [X] T061 HIGH — 在 `src/utils/mimeUtils.ts` 统一判定 PNG 的透明信息，覆盖合法的灰度 `tRNS` 及无效透明块。验证带灰度透明信息的输入和输出按 Seedream、Gemini 的文档处理，有冲突时仍拒绝 per FR-007 / US4/AC6 / T053 / T054 (partial)
- [X] T062 HIGH — 统一 `src/business/inputValidator.ts` 的 `tools/list` 和运行校验对提示词字符数的度量。覆盖包含非 BMP 字符的 4,000 和 4,001 字符边界，验证允许的提示词逐字传到上游 per FR-005 / FR-013 / US4/AC1 / T013 (partial)
- [X] T063 HIGH — 在 `src/business/fileManager.ts` 和 `src/server/errorHandler.ts` 保留参考图错误的安全原因、序号及具体改法。覆盖错误扩展名、MIME 不匹配、预检后文件变化，验证零上游请求、有界 MCP 错误及路径和底层异常不进入结果 per FR-010 / US2/AC2 / T018 / T019 / T045 (partial)
- [X] T064 LOW — 在 `src/business/fileManager.ts` 和 `src/server/mcpServer.ts` 复用原子发布前已校验的成功结果及耗时。验证 `processingTime` 包含排队及暂存并在提交前固定，提交失败仍返回分类错误 per US2/AC1 / T006 / T007 / T021 (partial)

## Phase 11: Convergence

- [X] T065 CRITICAL — 让 `src/api/openai/openaiImageClient.ts` 的 multipart 文件扩展名及各平台能力表中公开输出格式对应的 MIME 复用 `src/utils/mimeUtils.ts` 的共享映射。保留各模型独立选择的格式及响应范围，验证列工具、预检、multipart 文件名和实际保存格式一致 per Constitution I / FR-005 / T058 (contradicts)
- [X] T066 CRITICAL — 在 `src/server/mcpServer.ts`、`src/business/requestBudget.ts` 和 `src/business/fileManager.ts` 将接收、输出预检、排队、执行与暂存纳入同一个可检查的截止时间。在发布前按实际截止时刻拒绝逾期工作，即使定时器回调尚未运行。覆盖预检消耗时限、暂存后逾期、旧文件保留与租约释放 per Constitution IV / FR-010 / US2/AC3 / T008 / T021 (contradicts)
- [X] T067 CRITICAL — 移除 `src/utils/errors.ts` 中只有旧测试读取的 `FileOperationError.suggestion` 及相应旧分支，简化 `src/business/fileManager.ts` 的文件失败路径。用现行 `FILE_WRITE_FAILED` 结果回归保留短诊断、临时文件清理和旧文件保留 per Constitution III / FR-011 / SC-005 / T045 / T057 (contradicts)
- [X] T068 HIGH — 在 `src/api/imageTransport.ts` 与 `src/business/fileManager.ts` 之间复用已验证的 PNG 结果，保证发布前仍检查图像完整性、格式和透明约束，且同一生产响应只执行一次像素完整性校验。用大尺寸合法 PNG 验证内存与取消行为，并按计划复测性能 per Constitution IV / FR-008 / SC-004 / T005 / T059 (partial)
- [X] T069 HIGH — 加强 `src/utils/mimeUtils.ts` 和 `src/api/imageTransport.ts` 的有界 JPEG 完整性检查，拒绝缺少必需表或扫描数据无效的响应。保持合法基线及渐进 JPEG 的支持，确认畸形响应返回 `UPSTREAM_RESPONSE` 且无新文件发布，并按计划复测性能 per FR-010 / US2/AC3 / T005 / T018 (partial)
- [X] T070 HIGH — 在 `src/server-main.ts` 的启动失败路径输出 `ConfigError` 的安全改法。用真实 CLI 子进程覆盖缺模型、旧环境变量和不支持的原生选项，核对非零退出、简短 stderr、具体操作指引和空 stdout per FR-001 / FR-003 / US1/AC1 / T004 / T010 (partial)
- [X] T071 MEDIUM — 在 `src/api/gemini/capabilities.ts` 和 REST 请求构造中按适配器合同省略未指定的 `imageSize`，保留显式尺寸检查与精确请求体预算。同步 `docs/providers/gemini.md`，以回环捕获验证省略尺寸、显式 `1K` 和仅设置比例的请求 per FR-007 / US4/AC6 / T026 / T033 (contradicts)
- [X] T072 MEDIUM — 在 `src/business/fileManager.ts` 的输出计划中复用共享文件名协调规则，保留 `poster.v2` 一类未识别后缀并补上实际图像扩展名。验证不覆盖同名主干的现有图片，且 URI、文件名和实存文件一致 per FR-007 / US2/AC1 / T007 (contradicts)
- [X] T073 MEDIUM — 为 Gemini 与 Seedream 增加本地回环上游配合真实 stdio 子进程的可重复验收。复用三平台矩阵验证 `tools/list`、文生图、单图及有序多图编辑、提示词保留、单次图像调用及文件打开，并区分本地回归与待验证的真实端点 per SC-006 / T024 / T055 (partial)

## Phase 12: Convergence

- [X] T074 HIGH — 在 `src/api/gemini/geminiImageResponse.ts` 校验候选的过滤及异常结束状态后再选取内联图像。以回环用例覆盖 `SAFETY` 带有效 PNG、正常 `STOP` 和兼容端点省略结束状态，验证过滤响应返回 `UPSTREAM_RESPONSE` 且不发布文件 per FR-010 / US2/AC3 / T026 / T046 (partial)
- [X] T075 HIGH — 在 `src/api/seedream/capabilities.ts` 和 `src/api/seedream/seedreamImageClient.ts` 让合法透明编辑在省略 `outputFormat` 时仍发送原生 PNG 选项。保留普通调用的上游格式默认行为，同步 `docs/providers/seedream.md`，用回环上游验证实际请求及带透明信息的 PNG 文件 per FR-007 / US4/AC6 / T027 / T054 (partial)
- [X] T076 HIGH — 在 `src/business/inputValidator.ts` 和平台绑定中按所选模型的原生质量能力生成旧 `quality` 的迁移指引。OpenAI 指向 `OPENAI_IMAGE_QUALITY`，缺少原生质量选项的模型指引删除旧字段。覆盖 Gemini 2.5 Flash Image 和 Seedream，验证诊断简短且上游零调用 per FR-003 / US1/AC4 / T012 / T013 (partial)
- [X] T077 MEDIUM — 在 `src/business/fileManager.ts` 为参考图路径无法解析或预检阶段无法打开的情况提供序号、可公开的原因与具体改法。扩展 `src/server/__tests__/requestBoundaries.int.test.ts` 中第二张参考图缺失的回归，核对零上游调用、2 KiB 上限及路径和底层异常不进入结果 per FR-010 / US2/AC2 / T016 / T063 (partial)

## Phase 13: Convergence

- [X] T078 CRITICAL — 集中 `src/api/openai/capabilities.ts`、`src/api/gemini/capabilities.ts` 和 `src/api/seedream/capabilities.ts` 重复的模型标识字符校验与安全诊断，保留平台独有的配置校验边界。以配置回归验证三个平台注册模型及合法别名仍可绑定，含 URL 分隔符或内部空白的标识均在调用上游前被拒绝 per Constitution I / FR-001 / FR-005 / T004 / T009 (contradicts)
- [ ] T079 CRITICAL — 让 `src/api/gemini/capabilities.ts` 和 `src/api/seedream/capabilities.ts` 的 HTTP 状态回退复用 `src/api/errorClassification.ts` 的共享状态映射，清理共享 fetch 已负责处理的重复非成功状态分支。保留各平台对响应结构的检查，验证 401、403、429 及其他失败状态仍返回有界的分类诊断且无文件发布 per Constitution I / FR-005 / FR-010 / T005 / T045 (contradicts)
- [ ] T080 HIGH — 让 `src/server/mcpServer.ts` 与 `src/business/fileManager.ts` 按平台预检确定的实际候选格式规划输出，复用 OpenAI 绑定的 PNG 默认值构造上游请求并验证发布。回归省略格式时 PNG 文件引用符合 2 KiB 上限而 JPEG 候选超限的调用，核对 PNG 正常保存，保留显式 JPEG、透明输出及按实际上游格式保存的行为 per FR-007 / FR-009 / US2/AC1 / T007 / T014 / T054 (partial)
