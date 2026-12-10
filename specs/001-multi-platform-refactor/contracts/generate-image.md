# `generate_image` MCP 工具

支持 stdio 上的 `tools/list` 和 `tools/call`。服务返回本地文件引用。`tools/list` 根据实例绑定能力生成选项，调用校验检查相同能力，并检查取决于参数组合和参考图元数据的规则。

## 调用参数

| 字段 | 规则 |
| --- | --- |
| `prompt` | 必填字符串，去空白后须非空，最多 4,000 字符。校验后保留调用者原文、引号和引用角色。仅允许 [平台合同](provider-adapter.md) 记录的提示词传输规则。 |
| `inputImagePaths` | 可选的非空绝对路径数组。顺序表达参考图分工。每条路径最多 4,096 UTF-8 字节。 |
| `inputImages` | 可选的非空有序数组。每项包含 `mimeType` 和标准 Base64 图片字节 `data`，格式须与图片内容一致。 |
| `fileName` | 可选叶名称，沿用现有文件名清理和默认生成行为。已支持的扩展名可表达格式偏好。使用上游实际格式作为最终扩展名，保留 `poster.v2` 一类未识别的后缀。 |
| `imageSize` | 可选字符串。已配置模型支持的档位或像素尺寸。OpenAI 根据所选比例换算为原生尺寸。省略时采用平台合同的本地或原生默认。 |
| `aspectRatio` | 可选字符串。支持范围及生效方式见 [平台合同](provider-adapter.md)。 |
| `transparentBackground` | 可选布尔值。`true` 请求原生透明；对不支持该能力的操作、模型或 JPEG 组合给出错误。省略采用原生默认。 |
| `outputFormat` | 可选 `png` 或 `jpeg`，受模型和操作能力约束。显式字段及 `fileName` 扩展名若同时给出则必须一致。省略时支持按文件名偏好选择，或者让平台按语义决定输出。 |
| `useGoogleSearch` | 可选布尔值。仅在支持搜索的 Gemini 能力配置中列出。`true` 发起使用搜索的生图请求，默认省略搜索配置。 |

输入 schema 使用 `additionalProperties: false`，服务端也严格校验未知字段。直接收到旧 `model` 或 `provider` 时指向 `IMAGE_MODEL`、`IMAGE_PROVIDER` 及重启流程。旧 `quality` 在绑定模型支持原生质量时指向对应环境变量，否则提示删除该字段。`purpose`、`category`、`blendImages`、`maintainCharacterConsistency`、`useWorldKnowledge` 指向 `prompt` 中的等价表达。这些错误在开始读文件和访问上游前返回。上游支持但超出本地文件或请求预算时也返回可执行提示。

`inputImagePaths` 和 `inputImages` 互斥。提供任一字段执行编辑，均省略时执行文生图。两种输入共用实例与平台的图片数量、格式和解码后字节数限制。

## 成功结果

MCP `CallToolResult` 的 `isError` 为 `false`，`content` 为一条 `type: "text"` 项，`text` 包含 UTF-8 JSON。客户端可打开 `resource.uri` 指向的本地文件。成功文本解码后的示例：

```json
{
  "resource": {"uri":"file:///tmp/image/poster.png","name":"poster.png","mimeType":"image/png"},
  "metadata": {"provider":"openai","model":"gpt-image-2.6-flare","processingTime":240}
}
```

`processingTime` 是从接收请求到完成临时写入、准备发布的毫秒整数，包含排队。结果整体以 `Buffer.byteLength(JSON.stringify(result), 'utf8')` 计最多 2,048 字节。先预检候选文件 URI 的编码长度，发布前用实际结果再校验，保证可访问真实路径。超出预算的路径返回缩短输出目录或文件名的指引。

## 错误结果

MCP `CallToolResult` 的 `isError` 为 `true`，保留一条同样形式的文本项。错误体含 `error.code`、`error.message`、`error.suggestion` 和可选的 `error.details`。使用稳定代码区分 `INVALID_INPUT`、`UNSUPPORTED_OPTION`、`INPUT_LIMIT`、`BUSY`、`TIMEOUT`、`UPSTREAM_AUTH`、`UPSTREAM_RATE_LIMIT`、`UPSTREAM_FAILURE`、`UPSTREAM_RESPONSE` 和 `FILE_WRITE_FAILED`。未知错误使用短的通用错误。客户端取消时遵循 MCP 取消语义，通常无结果帧。

常规 `error.details` 可包含有限的 `provider`、`stage`、`statusCode` 和参考图序号。HTTP 401/403 使用 `UPSTREAM_AUTH`，429 使用 `UPSTREAM_RATE_LIMIT`，其他非 2xx 响应使用 `UPSTREAM_FAILURE`。这些错误还可包含以下诊断字段。

| 字段 | 含义 |
| --- | --- |
| `httpStatus` | HTTP 状态码。Gemini 在成功响应中封装错误时，可使用封装中的 HTTP 风格状态。兼容字段 `statusCode` 仍可读取。 |
| `networkCode` | 连接失败时可识别的网络错误码，例如 `ETIMEDOUT`、`ECONNREFUSED`。 |
| `upstreamCode` | 上游 `error.code`，数值转为字符串。 |
| `upstreamType` | 上游 `error.type`，缺失时取 `error.status`。 |
| `upstreamMessage` | 脱敏后的 `error.message`，最多 250 个字符。非 JSON 正文去除 HTML 标记后最多保留 200 个字符。 |

`error.message` 组合可用状态、上游代码或类型以及摘要。完整 `CallToolResult` 按 UTF-8 序列化最多 2,048 字节，优先缩短重复出现在 `message` 和 `details` 中的摘要，保留错误代码和状态。HTTP 错误正文最多读取 32 KiB，同时受实例响应上限约束。正文无法读取或 JSON 不完整时仍返回 HTTP 状态。

非 2xx 响应通过 stderr 记录一行 JSON，包含平台、模型、HTTP 状态和可用的脱敏诊断，结构化消息最多 1,024 个字符。工具结果与诊断日志均排除凭证、原始请求正文、提示词回显、图片数据、完整上游响应和堆栈。
