# 真实端点与宿主验收记录

验证日期：2026-12-10。按 `quickstart.md` 的真实端点与宿主流程记录。

## 状态

**待验证（环境缺少真实凭证与目标 MCP 宿主）**。本环境没有 OpenAI、Gemini Developer API、BytePlus ModelArk 的真实 API 密钥，也没有可用于交互演练的 MCP 宿主客户端，因此无法执行依赖真实服务的步骤。

已在本地回环 HTTP 与真实 stdio 子进程下完成的验收（见测试与 `performance-comparison.json`）：

- 三个平台各自绑定到显式模型，工具声明只含绑定能力支持的参数。
- 直接提示词调用保留原文；OpenAI 有序 multipart 编辑、Gemini `v1beta :generateContent` 的搜索与显式格式、Seedream 的精确尺寸与 alpha 编辑均在模拟端点核对了请求字段、调用次数与文件交付。
- 每条成功恰有一次图像请求、零次文字请求；返回只含文件引用与元数据，且不超过 2 KiB。
- 缺失/冲突配置和旧输入在离开本地前被拒绝，上游零请求。
- 真实 stdio 子进程握手、`tools/list`、`tools/call` 与文件打开回归通过。

## 待执行步骤（具备凭证与宿主后）

1. 为每个平台分别配置 `IMAGE_PROVIDER`、`IMAGE_MODEL`、`IMAGE_API_KEY` 与短路径 `IMAGE_OUTPUT_DIR`；兼容端点或别名按配置合同补齐 `IMAGE_API_BASE_URL`、`IMAGE_MODEL_PROFILE`。
2. 用直接调用提交 `{"prompt":"A green ceramic cup on a plain desk"}`，打开返回 URI，核对文件存在、像素内容与格式。
3. 在支持 Skill 的客户端安装 `image-prompt-guide`，生成含引号内文字（如“春日限定”）的招贴，分别核对客户端提交的提示词与最终文件；再提供主图与字体参考图做局部编辑，核对参考顺序、提示词分工与输出。
4. 在三平台真实端点分别核对：OpenAI 自定义端点有序 multipart、Gemini Developer API 的搜索与显式 PNG/JPEG、Seedream 单图 alpha 编辑；记录目标服务版本、兼容端点实际接受的字段与失败原因。
5. 从 README 的三个平台文档入口完成凭证、模型与默认选项的配置演练。

执行后将所测端点、宿主、服务版本与结果补入本文，并将状态改为“已验证”。
