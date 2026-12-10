# 实现计划：多平台生图服务重构

**功能标识** `001-multi-platform-refactor` · **规划基线** `main`（`652522a`）· **日期** 2026-12-10

**输入** [功能规格](spec.md)、[能力盘点](current-capabilities.md)、[架构和性能审计](architecture-audit.md)

## 摘要

每个 stdio MCP 进程在启动时绑定一个平台、一个显式模型和该模型的能力配置。保留 `generate_image` 的文本生图、有序参考图编辑和本地文件交付。各平台模块定义模型能力、原生选项、请求构造和上游错误映射。公共工作流负责预检、并发和字节预算、文件发布以及有界 MCP 返回。服务直接发送调用者准备好的提示词。旧会话覆盖、公共质量设定和增强参数在相应输入边界返回迁移提示。

## 技术背景

| 项目 | 设计 |
| --- | --- |
| 语言和运行时 | TypeScript ESM，依照 `package.json` 支持 Node 22、24、26 的指定版本范围，以 `.nvmrc` 的 22.23.4 跑基准，使用 pnpm。 |
| 主要依赖 | 保留 MCP SDK 和 OpenAI SDK。Gemini 保留当前 `v1beta :generateContent` HTTP 协议，使用 Node `fetch` 发送已核对的 REST 字段。Seedream 保留 Node `fetch`。清理仅供删除功能使用的依赖，由类型检查及 Knip 确认。 |
| 存储 | 本地输入和输出文件。继续使用临时文件及同目录原子发布。输出目录沿用 `IMAGE_OUTPUT_DIR`，省略时为 `./image`。 |
| 测试 | Vitest 单元与本地 HTTP 集成、实际 stdio 子进程、独立基准进程。`pnpm run check:all` 执行 Biome、Knip、编译和测试。 |
| 目标平台 | 沿用现有 Windows、macOS、Linux 的 Node CLI 与本地 MCP 宿主。验证平台相关的文件 URI、覆盖及取消行为。 |
| 性能 | `CallToolResult` 编码最多 2 KiB。受支持运行时上重建基线，单次负载峰值 RSS ≤ 基线，四次并发峰值 RSS ≤ 基线的 80%，冷启动中位数 ≤ 基线的 110%。记录成功数、排队和耗时。 |
| 初始资源上限 | 单图 10 MiB、每请求 32 MiB 原始参考数据、每实例共享 32 MiB 活动参考数据、2 个活动请求、16 个等待请求、总时限 300 秒。每响应 48 MiB 解压后正文和 32 MiB 解码图像。平台限制可进一步收紧。 |
| 范围 | 三个平台、一个 MCP 工具、每次交付一张图。用测试平台验证不同返回形式的接入。 |

## Constitution Check

- **实施前**。按项目章程 1.1.0 复核。公共规则集中在共享模块，原生选项和能力由各平台模块持有。配置绑定显式模型，废弃入口和依赖按任务拆除。准入、传输和文件发布执行公共资源边界。平台文档与 README 随功能交付。每项任务通过适用的验证后单独提交，提交信息包含任务编号。
- **验收**。按 FR-001–FR-013 和 SC-001–SC-006 对照下方覆盖表。OpenAI 原生质量的六种取值和省略行为以[配置合同](contracts/configuration.md)及 T011 为准。保留 stdio 启动和现有文件行为的回归覆盖，按[验证指南](quickstart.md)复测资源性能并核验真实平台和宿主。
- **收敛复核（Phase 8）**。初次实施虽按本检查拆除废弃入口，收敛复核仍发现遗留的通用质量与提示词增强兼容层，违反章程 III「禁止为已废弃功能留下兼容层、回退路径或继续接受旧参数」。该冲突已由 T042–T044 修复：移除兼容层、旧库导出与废弃关键字，保留 `LEGACY_IMAGE_SETTINGS` / `FIELD_MIGRATIONS` 迁移拒绝回归。当前工件与章程无未解决的 MUST 冲突；`spec.md` 的拟议性能门槛（SC-004）已由基准复测确认，见 `validation/performance-summary.json`。

## 项目结构

```text
specs/001-multi-platform-refactor/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
    ├── configuration.md
    ├── generate-image.md
    └── provider-adapter.md
```

```text
src/
├── index.ts                         # CLI 入口
├── server-main.ts                   # 配置读取、启动诊断和 stdio
├── server/
│   ├── imageProviderRegistry.ts     # 平台注册和唯一实例绑定
│   ├── mcpServer.ts                # 工具声明和调用编排
│   └── __tests__/                  # 平台合同、MCP 边界和 stdio 回归
├── api/
│   ├── imageClient.ts              # 共享适配器类型
│   ├── imageTransport.ts           # 带上限的 HTTP 正文与错误处理
│   ├── inputImages.ts              # 图像编码及预检字节计算
│   ├── openai/                     # OpenAI 能力和传输实现
│   ├── gemini/                     # Gemini 能力和传输实现
│   └── seedream/                   # ModelArk 能力和传输实现
├── business/
│   ├── inputValidator.ts           # 公共工具字段与过时入口诊断
│   ├── requestBudget.ts            # 限额与排队租约
│   ├── fileManager.ts              # 参考图句柄及原子保存
│   └── responseBuilder.ts          # 有界 MCP 结果
└── utils/                          # 配置、格式辨识、日志和路径安全
README.md
docs/providers/{openai,gemini,seedream}.md
server.json
```

沿用单 npm 包和现有分层。迁移三个现有图像客户端及其平台专有测试到相应目录。`imageProviderRegistry.ts` 负责组合，平台目录各自持有其规范和默认值，公共模块只有可复用的处理规则。生产入口、测试与文档均可追溯到同一份已绑定模型能力。

## 设计与依赖顺序

1. **配置和平台绑定**。由启动入口读取环境，先处理废弃变量，再验证所选平台、凭证、端点、模型和原生选项。已知模型直接选择平台内的已验证能力，未知标识需要显式绑定到平台已验证的能力配置。上游始终使用 `IMAGE_MODEL`。能力数据可在启动和列工具时独立访问，图像传输依赖在首次调用时加载。
2. **工具和平台接入**。将现有适配器搬到平台目录，收敛到单一合同。使用同一能力表构建 `tools/list` 和执行参数校验。按模型开放编辑、尺寸、宽高比、格式、透明背景及 Gemini 搜索。保留兼容的文件名扩展名偏好和正常文件替换。测试平台经过相同注册、归一化和保存流程。
3. **文件和资源边界**。请求先通过参数校验和文件元数据预检，再进有界队列。准入后用句柄复核尺寸和格式，控制编码和响应分配。所有适配器使用共同的响应上限、总截止时间及取消信号。只有在完整图片已验证、返回可编码且临时写入完成时发布文件。
4. **删除过时工作流**。删除文字客户端、提示词组装、文字回退、跨平台客户端缓存、CLI `skills` 分支和废弃的库入口。切换兼容测试的期望，保留对旧输入的短诊断。同步 README、平台文档和 `server.json`。
5. **验证和性能复测**。对三个发布平台及测试平台运行本地模拟验收。比较两个 Git 版本的独立子进程，并按目标端点和宿主进行可选的真实调用。复测步骤见 [验证指南](quickstart.md)。

## 规格覆盖

| 规格 | 设计与验证入口 |
| --- | --- |
| FR-001–FR-004，SC-001 | [实例配置](contracts/configuration.md) 和启动／原生默认验证 |
| FR-005–FR-007，SC-002 | [平台接入](contracts/provider-adapter.md)、[工具契约](contracts/generate-image.md) 和平台矩阵 |
| FR-008–FR-010，SC-003–SC-004 | [数据模型与生命周期](data-model.md) 和大小、取消、写入及基准场景 |
| FR-011–FR-013，SC-005–SC-006 | [验证指南](quickstart.md) 中的零文字调用、兼容迁移、README 和 Skill 流程 |
