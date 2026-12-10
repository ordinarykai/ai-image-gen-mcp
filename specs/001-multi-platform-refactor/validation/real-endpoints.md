# 真实端点与宿主验收记录

验证日期：2026-12-10。按 `quickstart.md` 的真实端点与宿主流程记录。

## 状态

**部分已验证**：OpenAI 平台经真实兼容网关完成文生图与有序多图编辑（此前一次 429 限流，稍后重试成功）。Gemini Developer API、BytePlus ModelArk Seedream 与需要人工交互的 MCP 宿主/Skill 客户端流程仍为待验证，原因见文末。

验收方式：以真实凭证启动 `dist/index.js` 的真实 stdio 子进程，用 MCP SDK 客户端执行 `initialize`、`tools/list`、`tools/call`，不经过任何模拟上游。凭证仅通过进程环境变量传入，未写入仓库文件。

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

## 仍待验证

- **Skill 文案与宿主交互（步骤 2）**：本环境无支持 `image-prompt-guide` 的交互式 MCP 客户端宿主，无法演练客户端安装、引号内文字“春日限定”提示词的提交核对与人工打开文件；该部分在回环 HTTP 与真实 stdio 下已按 `quickstart.md` 用精确提示词和调用次数核对（见本地验收）。
- **Gemini Developer API（步骤 3）**：无 Google Developer API 真实凭证，真实搜索与显式 PNG/JPEG 仅在回环端点核对。
- **BytePlus ModelArk Seedream（步骤 3）**：已取得真实 API key 并确认有效（`GET /api/v3/models` 返回 200，含项目绑定的 `dola-seedream-5-0-pro-260628`）；但该账号尚未开通任何 Seedream 模型，`POST /images/generations` 对 5.5/5.0-pro/5.0-flash/5.0/4.5/4.0 均返回 `404 ModelNotOpen`，真实文生图与 alpha 编辑因此未能执行（仍在回环端点核对）。下一步：在 Ark 控制台为账号开通 Seedream 模型或领取免费额度后重跑。
- **三个独立平台文档入口演练（步骤 4）**：README 与 `docs/providers/*.md` 已按配置合同核对；真实凭证仅覆盖 OpenAI 兼容端点。

## 本地回环与真实 stdio 已覆盖（补充）

- 三个平台各自绑定到显式模型，`tools/list` 只声明绑定能力支持的参数；直接提示词保留原文；每条成功恰有一次图像请求、零次文字请求，返回不超过 2 KiB。
- 缺失/冲突配置和旧输入在访问上游前被拒绝；真实 stdio 子进程握手、`tools/list` 与 `tools/call` 回归通过（见测试与 `performance-comparison.json`）。

具备 Gemini/Seedream 凭证与交互式宿主后，按上文“仍待验证”逐项补入本文并将对应状态改为“已验证”。
