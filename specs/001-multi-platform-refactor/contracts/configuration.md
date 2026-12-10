# MCP 实例配置

`ai-image-gen-mcp` 通过 stdio 运行。配置在启动时读一次。失败时向 stderr 提供指明变量及改法的简短消息，再以非零状态退出。启动阶段只做本地校验，端点连通性和账户权限在实际图像请求时确认。stdout 仅用于 MCP。

同一时间，当前 MCP 进程只绑定一个平台和一个显式模型。不支持在进程内动态切换、多平台并行路由或多实例并存。更换平台或模型时，直接修改当前 MCP 配置中的 `IMAGE_PROVIDER`、`IMAGE_MODEL` 等环境变量，然后重启客户端。

| 环境变量 | 取值及省略行为 |
| --- | --- |
| `IMAGE_PROVIDER` | `openai`（默认）、`gemini`、`seedream`。 |
| `IMAGE_MODEL` | 必填。所选端点接受的单一模型、部署标识或推理端点 ID。去除外围空白后必须非空，UTF-8 最多 128 字节。标识按平台路由规则校验。 |
| `IMAGE_MODEL_PROFILE` | 可选。`IMAGE_MODEL` 已在所选平台能力表中时自动匹配。未知别名须显式设置为同平台已核验的能力配置标识。已知模型采用与它一致的配置。此变量只影响本地能力绑定。 |
| `IMAGE_API_KEY` | 必填。选定端点的凭证，仅发送给该实例明确配置的图像 API。 |
| `IMAGE_API_BASE_URL` | 可选。平台兼容的绝对 HTTP(S) 基础 URL。省略采用该平台默认端点。禁止内嵌凭证、查询及片段。自定义值按平台规则拼接路由，禁止图像调用跟随重定向。 |
| `IMAGE_OUTPUT_DIR` | 可选。绝对路径或相对于进程当前工作目录的路径，默认 `./image`。 |

## 模型能力配置

使用已注册模型时可省略 `IMAGE_MODEL_PROFILE`。使用网关别名、私有部署标识或 ModelArk 推理端点 ID 时，从下表选择同平台且与目标模型能力匹配的值。上游收到配置中的 `IMAGE_MODEL` 原值。示例见 [README 配置选项](../../../README.md#配置选项)。

服务按绑定的能力配置校验尺寸、格式、透明度与原生选项。已停用的 `gpt-image-1`、`gpt-image-1-mini`、`gpt-image-1.5` 和已弃用的 `gemini-2.5-flash-image-preview` 均未注册。

| `IMAGE_PROVIDER` | `IMAGE_MODEL_PROFILE` 合法值 | 原生变量 | 原生变量取值及默认行为 |
| --- | --- | --- | --- |
| `openai` | `gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`、`gpt-image-2.5-flare`、`gpt-image-2.5-sunburst` | `OPENAI_IMAGE_QUALITY` | `auto`、`low`、`medium`、`high`、`xhigh`、`max`。默认 `auto`，显式发给上游。2.5 档尺寸仅 `1K`/`2K`，2.6 档含 `4K`。 |
| `gemini` | `gemini-nano-banana-3`、`gemini-3-pro-image`、`gemini-3.1-flash-image`、`gemini-nano-banana-2.1`、`gemini-2.5-flash-image` | `GEMINI_THINKING_LEVEL` | `minimal`、`medium`、`high`。默认 `medium`，使用 REST 对应的原生枚举。`gemini-2.5-flash-image` 不支持思考与搜索，设置该变量启动失败且不发送 `thinkingConfig`；3.1-flash 与 2.1 额外支持 `1:4`/`1:8`/`4:1`/`8:1` 比例。 |
| `seedream` | `dola-seedream-5-0-pro-260628`、`doubao-seedream-5-0-flash-260915`、`doubao-seedream-5-0-260128`、`doubao-seedream-4-5-251128`、`doubao-seedream-4-0-250828` | `SEEDREAM_OPTIMIZE_PROMPT_MODE` | `standard`、`fast`。默认 `standard`，通过图像请求发送。仅 5.0-pro 与 4.0 接受 `fast`；4.5/4.0 仅 `jpeg`，5.0-flash/5.0-lite 仅 `standard`。 |

各原生变量只能用于相应平台和支持该项的模型能力配置。后续模型若按原生接口省略该项，应在相应平台文档列出省略行为，手动设置时返回配置错误。

## 端点和认证

| 平台 | 基础路径及请求 | 凭证 |
| --- | --- | --- |
| OpenAI | 基础地址包含 `/v1` 或中转的等效前缀。附加 `/images/generations` 或 `/images/edits`。编辑端点支持有序 multipart。 | `Authorization: Bearer …` |
| Gemini | 基础地址包含部署前缀。追加 `/v1beta/models/{model}:generateContent`。 | `x-goog-api-key` |
| Seedream | 基础地址包含 ModelArk 区域的 `/api/v3` 或中转的等效前缀。附加 `/images/generations`。 | `Authorization: Bearer …` |

使用兼容端点的凭证和模型名。兼容端点分别验证文本生图和编辑，OpenAI 编辑验证流式 multipart。输入参考图按本地路径读取。平台响应的远端文件下载权由适配器合同定义。

## 迁移

- 环境中存在 `IMAGE_QUALITY` 时，启动诊断提示移除该变量，并按选定平台文档设置原生变量。
- 环境中存在 `SKIP_PROMPT_ENHANCEMENT` 时，启动诊断提示移除该变量并在客户端准备提示词。任何仍需识别的仓库旧增强变量沿用此迁移策略。
- 工具调用中的 `model`、`provider`、`quality` 及增强参数由 [工具契约](generate-image.md) 拒绝并指向对应的新入口。
