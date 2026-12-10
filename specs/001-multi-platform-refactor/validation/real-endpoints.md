# 真实端点与宿主验收记录

验证日期：2026-12-10。按 `quickstart.md` 的真实端点与宿主流程记录。

## 状态

**部分已验证。** OpenAI 兼容网关的文生图和有序多图编辑、火山方舟 Seedream 的文生图和带 alpha 的编辑已验证。Codex CLI 已验证加载 Skill、原样提交文案、有序传图和打开结果文件。双图编辑首轮成品文案错误，复试文字正确，仍有标题区外的像素差异与 1 像素高度偏差。Gemini Developer API 仍待验证。

平台端点验收使用 MCP SDK 连接 `dist/index.js` 的真实 stdio 子进程，执行 `initialize`、`tools/list` 和 `tools/call`。Skill 验收改由 Codex CLI 启动已发布的 MCP，向同一真实兼容网关调用。凭证仅通过进程环境变量传入。

## 已验证：OpenAI 兼容端点

端点与服务：

- `IMAGE_PROVIDER=openai`、`IMAGE_MODEL=gpt-image-2.6-flare`、`IMAGE_API_BASE_URL=https://api.muzeai.top/v1`、`IMAGE_OUTPUT_DIR` 为本机临时短路径。
- `GET /v1/models` 返回 200，`data[]` 含 `gpt-image-2.6-flare` 等五个图像模型，`supported_endpoint_types` 含 `image-generation`。网关为 OpenAI 兼容实现；真实服务版本未暴露，仅记录所测基础地址。
- `tools/list` 仅暴露 `generate_image`，schema 字段与工具合同一致（`prompt`、`fileName`、`inputImagePaths`、`imageSize`、`aspectRatio`、`outputFormat`、`transparentBackground`，`additionalProperties:false`）；握手 288 ms。

直接调用（验证指南步骤 1）：

- 调用 `{"prompt":"A green ceramic cup on a plain desk"}`，`isError=false`，耗时 16,501 ms。
- 返回 `resource.uri` 为真实 `file://` 路径，文件名与 MIME 为 `image/png`；落盘 1,750,449 字节，文件签名 `89504e470d0a1a0a`（合法 PNG）。目视核对为浅色桌面上的绿色陶瓷马克杯，像素内容与提示词一致，可正常打开。
- 返回仅含 `resource` 与 `metadata`（`provider=openai`、`model=gpt-image-2.6-flare`、`processingTime`），无上游原文或凭证。

有序多图编辑（验证指南步骤 3 的 OpenAI multipart 部分）：

- 以刚生成的绿色杯子图为主图，本地构造一张 32×32 红色 PNG 为风格参考图，按 `[主图, 风格图]` 顺序传入 `inputImagePaths`，提示词要求仅把杯子改为深海军蓝并保留形状与桌面。
- `isError=false`，耗时 37,718 ms，落盘 `edited-cup.png` 1,746,552 字节、签名 `89504e470d0a1a0a`。目视核对杯子由绿变深蓝，形状、木质桌面与光照保持，参考图顺序与提示词分工在真实网关上生效。
- `fileName` 表达的 `.png` 偏好与上游实际格式一致，最终扩展名为 PNG；编辑经真实流式 multipart 提交到兼容端点完成。

## 已验证：Seedream 国内端点（火山方舟）

此前海外 BytePlus key 有效但账号未开通任何 Seedream 模型（`404 ModelNotOpen`，含财务签约资格错误），改用国内火山方舟账号完成真实验收。

端点与服务：

- `IMAGE_PROVIDER=seedream`、`IMAGE_MODEL=doubao-seedream-5-0-flash-260915`、`IMAGE_MODEL_PROFILE=dola-seedream-5-0-pro-260628`、`IMAGE_API_BASE_URL=https://ark.cn-beijing.volces.com/api/v3`、`IMAGE_OUTPUT_DIR` 为本机临时短路径。别名通过能力配置绑定到项目已实现的 5.0 Pro 能力，上游收到真实模型名。
- `GET /api/v3/models` 返回 200，含 `doubao-seedream-5-0-flash-260915` 等图像模型；空 prompt 探测该模型返回 `MissingParameter` 而非 `NotFound`，确认账号已开通，其他未开通模型返回 `InvalidEndpointOrModel.NotFound`。
- `tools/list` 仅暴露 `generate_image`，schema 字段与 OpenAI 实例一致且不含 `useGoogleSearch`，握手 348 ms。

直接调用（验证指南步骤 1）：

- 调用 `{"prompt":"A red origami fox on a white background", "outputFormat":"png"}`，`isError=false`，耗时 13,267 ms。
- 落盘 `seedream-cn-t2i.png` 5,048,571 字节、签名 `89504e470d0a1a0a`（合法 PNG）；PNG IHDR 为 2048×2048、8 位 RGB（colorType=2），MIME `image/png`。
- metadata 为 `provider=seedream`、`model=doubao-seedream-5-0-flash-260915`、`processingTime`，证明别名绑定未篡改上游模型名。

带 alpha 的编辑（验证指南步骤 3 的 Seedream alpha 部分）：

- 本地构造 1024×1024 的 RGBA PNG（左半不透明、右半透明）作单张参考图，请求 `transparentBackground:true` 与 `outputFormat:png`。
- `isError=false`，耗时 23,040 ms；落盘 `seedream-cn-alpha.png` 6,536,838 字节、签名 `89504e470d0a1a0a`；PNG IHDR 为 2048×2048、8 位 **RGBA（colorType=6，含真实 alpha 通道）**，透明背景编辑在真实上游生效。
- 原图 2048×2048（5–6 MB）超过图像预览大小限制，用仅依赖 `node:zlib` 的一次性脚本解码并降采样到 512×512 后目视核对：文生图为白底红色折纸狐狸，内容正确；alpha 编辑图预览为左半白、右半蓝色渐变——逐像素检查 alpha 通道确认左半区平均 alpha=0（完全透明，预览器将透明渲染为白色），右半区平均 alpha≈251.8（不透明），透明编辑真实生效。除目视外，另以文件签名、IHDR 尺寸/色彩类型、字节数、MIME 与 metadata 作为机器可核对证据。

## Skill 文案与宿主交互（步骤 2）

- **版本。** 验收前用 `npm view ai-image-gen-mcp dist-tags --json --prefer-online --registry=https://registry.npmjs.org` 查到官方 `latest` 为 `0.22.0`。本机 npx 缓存中的 `0.22.0` 与官方包的完整性值一致。本机默认 npm 镜像仍返回 `0.21.0`，本次在独立的 Windows Codex CLI `0.173.0` 会话中直接启动已缓存的 `0.22.0` 入口。真实上游为 `https://api.muzeai.top/v1`，返回模型为 `gpt-image-2.6-flare`。
- **Skill 加载。** 已安装的 `image-prompt-guide` 锁文件记录提交 `dba2d31bbf12a9cb0753638a69366a291e64bc8f`。本机 `SKILL.md` 和示例在统一换行后均与上游当日 `main` 的文件一致。首次子会话的 Windows 应用运行时配置服务不可用，未发起生图。后续以独立 `codex exec` 会话的 `danger-full-access` 模式通过只读工具加载已安装的 Skill，并从宿主 JSON 事件核对实际工具参数与返回值。
- **招贴通过。** 宿主提交的提示词保留 `"春日限定"`，指定顶部居中的唯一文案，发起一次 `generate_image`。按返回的 `file://` URI 打开 `skill-poster.png`，确认画面标题为“春日限定”，PNG 为 1024×1536。另一次调用制作字体样张 `skill-type-reference.png`，样张文案为“山间来信”。
- **有序双图编辑。** 两次调用均按 `[skill-poster.png, skill-type-reference.png]` 传绝对路径，明确图 1 是主图、图 2 仅提供字体笔触，并原样引用目标标题 `"夏日限定"`。两次均各发起一次 `generate_image`。首轮返回 `skill-poster-edited.png`（1024×1536），打开后发现标题写成了样张的“山间来信”，成图文案未通过。复试沿用同一对图，把目标标题放在提示词首行，逐字指定字形并要求重绘。返回的 `skill-poster-edited-retry.png` 标题为“夏日限定”，采用墨绿粗笔飞白，保留了杯碟、枝叶、纸底和边框的整体构图。复试成图为 1024×1535，标题下方仍有色调与纹理差异，严格的标题区外像素保留未通过。
- **本地回归。** `openaiStdio.test.ts`、`byteplusSeedreamProvider.int.test.ts` 和 `requestBoundaries.int.test.ts` 共 96 项通过、3 项跳过。回环上游核对逐字提示词、参考图顺序、每条成功请求恰有一次生图调用和零次文字增强调用。

## 仍待验证

- **Gemini Developer API（步骤 3）**：已取得真实 Google AI Studio key 并确认有效（`GET /v1beta/models` 返回 200、50 个模型，含项目绑定的 `gemini-nano-banana-3` 与 `gemini-2.5-flash-image`、`gemini-3.1-flash-image-preview` 等，均支持 `generateContent`）；但该 key 处于免费层，对生图模型的配额为 **0**——对三个模型直接 POST `:generateContent` 均返回 `429`，错误明确为 `generate_content_free_tier_requests/input_token_count, limit: 0`。因此真实生图、搜索与显式 PNG/JPEG 未能执行（仍在回环端点核对）。下一步：在 Google AI Studio 为该账号开通结算（付费层）后重跑。
- **三个独立平台文档入口演练（步骤 4）**：README 与 `docs/providers/*.md` 已按配置合同核对；真实凭证覆盖 OpenAI 兼容端点与 Seedream 国内端点，Gemini 文档未做真实演练。
- **海外 BytePlus Seedream**：海外 key 有效但账号未开通模型且财务签约未完成（`OperationDenied.TradeError.NotPaymentQualified`），已改用国内端点完成等价验收；海外端点本身未验证。

## 本地回环与真实 stdio 已覆盖（补充）

- [三平台矩阵](../../../src/server/__tests__/byteplusSeedreamProvider.int.test.ts) 为 OpenAI、Gemini 和 Seedream 各运行真实 CLI 子进程，分别验证文生图、单图编辑及有序多图编辑。每个用例核对 `tools/list`、认证、模型绑定、提示词原文、参考图顺序和可打开的结果文件。每条成功恰有一次图像请求、零次文字请求，返回不超过 2 KiB。
- 缺失/冲突配置和旧输入在访问上游前被拒绝；真实 stdio 子进程握手、`tools/list` 与 `tools/call` 回归通过（见测试与 `performance-comparison.json`）。

完成真实 Gemini、文档入口和海外 BytePlus 演练后，在此补入相应验收记录。
