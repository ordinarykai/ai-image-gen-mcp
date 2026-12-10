# Gemini 图片实例

## 凭证与模型

```sh
IMAGE_PROVIDER=gemini
IMAGE_MODEL=gemini-nano-banana-3
IMAGE_API_KEY=你的密钥
```

当前在售能力配置共五个模型，均免 `IMAGE_MODEL_PROFILE`：

| 模型 | 尺寸档位 | 思考级别 | 联网搜索 | 比例 |
| --- | --- | --- | --- | --- |
| `gemini-nano-banana-3` | `1K` / `2K` / `4K` | 支持 | 支持 | 常规 |
| `gemini-3-pro-image` | `1K` / `2K` / `4K` | 支持 | 支持 | 常规 |
| `gemini-3.1-flash-image` | `1K` / `2K` / `4K` | 支持 | 支持 | 含 `1:4` / `1:8` / `4:1` / `8:1` |
| `gemini-nano-banana-2.1` | `1K` / `2K` / `4K` | 支持 | 支持 | 含 `1:4` / `1:8` / `4:1` / `8:1` |
| `gemini-2.5-flash-image` | 仅 `1K` | 不支持 | 不支持 | 常规 |

已弃用的 `gemini-2.5-flash-image-preview` 不再注册。使用 Developer API 兼容端点时，用 `IMAGE_MODEL_PROFILE` 把网关别名绑定到同平台能力；上游始终收到 `IMAGE_MODEL` 原值。

## 端点与协议

省略 `IMAGE_API_BASE_URL` 时使用 `https://generativelanguage.googleapis.com`。服务向 `${基础地址}/v1beta/models/{model}:generateContent` 发送 REST 请求，使用 `x-goog-api-key` 头，禁用重定向与自动重试。兼容端点需接受 `v1beta :generateContent` 字段形状。

## 原生思考级别

`GEMINI_THINKING_LEVEL` 取 `minimal`、`medium`、`high`，默认 `medium`，映射为 REST 的 `thinkingConfig.thinkingLevel`。设置为不支持的值会在本地启动失败。`gemini-2.5-flash-image` 不支持思考级别：为该模型设置此变量会启动失败，请求中不会发送 `thinkingConfig`。

## 最小调用

使用上面的 `gemini-nano-banana-3` 配置启动实例后，向 `generate_image` 传入以下参数。此调用采用上游默认尺寸和默认的 `MEDIUM` 思考级别，省略搜索和显式格式字段，并按实际的 PNG 或 JPEG 类型保存。

```json
{"prompt":"清晨自然光下的绿色陶瓷咖啡杯"}
```

## 尺寸、比例、格式与搜索

`imageSize` 取能力表中的档位，`aspectRatio` 取能力表比例。只在指定这些参数时把对应字段放入 `generationConfig.imageConfig`。省略尺寸时采用上游默认的 `1K`，省略比例时由上游决定。`transparentBackground: true` 发送 `imageConfig.background: "TRANSPARENT"` 并要求带透明信息的 PNG 输出。

显式 `outputFormat` 发送 `generationConfig.responseFormat.image`，`mimeType` 为 `IMAGE_PNG` 或 `IMAGE_JPEG`，`delivery` 为 `INLINE`。省略格式时接受上游返回的支持类型。

`useGoogleSearch: true` 仅在支持搜索的能力配置中列出，发送 `tools[].googleSearch.searchTypes` 的网页与图片搜索；`gemini-2.5-flash-image` 不支持搜索，该参数在其 schema 中不出现。

参考图内联正文必须小于 20,000,000 字节；该限制按完整 UTF-8 JSON 信封与 Base64 膨胀后计算，在读取与编码图片前估算。

## 编辑与响应

提供 `inputImagePaths` 或 `inputImages` 即为编辑。最多 14 张，支持 PNG、JPEG、WebP，按调用顺序作为 `inlineData` 放在提示词之前，提示词原文不变。

服务检查阻止状态、结束原因，并选取唯一有效的内联输出图像。空图像、内容过滤或畸形响应返回分类错误，不产生文件。

## 常见错误与真实端点验证

- 未知模型缺少 `IMAGE_MODEL_PROFILE`：启动失败，上游零请求。
- 在 Gemini 实例上设置其他平台原生变量，或在其他平台实例上设置 `GEMINI_THINKING_LEVEL`：启动失败。
- 显式格式、搜索与透明字段在目标 Developer API 端点是否接受，需按仓库验证指南在实际端点记录；兼容端点若不支持相应字段会显式失败。
- HTTP 401/403、429 分别映射为认证与限流错误；上游错误文本不进入工具结果。
