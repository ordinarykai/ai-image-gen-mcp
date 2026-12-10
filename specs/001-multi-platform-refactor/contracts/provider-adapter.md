# 图像平台接入合同

## 接入点

`src/server/imageProviderRegistry.ts` 组合各平台模块。每项接受同一类实例配置，提供可检索的模型能力、原生配置校验和一条图像执行路径。平台模块负责解析部署模型和能力配置，生成工具选项及原生参数，发送请求、解释上游特有状态和归一化单张图像。平台模块不可导入其他平台的规则。

平台执行接收已校验的能力绑定、操作、提示词、按调用顺序排列且已按预算取得的参考图、原生参数、输出偏好及取消信号。返回一张受限并已归一化的图像或已分类的错误。传输上限、文件保存及 MCP 序列化由共享设施负责。新增平台适配器须能用本地模拟上游独立运行。

## 首轮平台合同

下表按平台代表模型描述请求协议；同平台多个在售模型共用该协议，但各自的能力档独立决定尺寸、比例、格式、透明度与原生选项取值域（完整清单见 [实例配置](configuration.md)）。例如 Gemini 2.5 Flash Image 不支持思考与搜索且仅 `1K`，Seedream 4.5/4.0 仅 `jpeg`。已停用或弃用的型号不注册。

| 选项 | OpenAI 2.6 Flare／Sunburst | Gemini Nano Banana 3 | Seedream 5.0 Pro |
| --- | --- | --- | --- |
| 生图及编辑 | `/images/generations` JSON，`/images/edits` 有序 multipart。 | `v1beta :generateContent`，依序内联参考图，再发送提示词。 | `/images/generations`，一张参考图用数据 URL 字符串，多张用有序数组。 |
| 参考图 | 最多 16 张，PNG、JPEG、WebP。 | 最多 14 张，PNG、JPEG、WebP。内联正文须小于 20,000,000 字节。 | 最多 10 张，PNG、JPEG。透明编辑另有限制。 |
| 大小和比例 | `1K`、`2K`、`4K` 换算原生 `size`。省略按现有 `1K`、`1:1` 行为。长短边比 ≤ 3，尺寸以 16 对齐，单边 ≤ 3,840，总像素 655,360–8,294,400。 | 在 `generationConfig.imageConfig` 发送模型支持的 `imageSize`（保留 `1K`、`2K`、`4K`）和 `aspectRatio`。省略由上游决定，模型默认 `1K`。 | 原生 `size` 接受 `1K`、`1.5K`、`2K` 或合法 `WxH`。省略沿用上游 `2K`。使用档位或省略尺寸时，显式 `aspectRatio` 追加为建议性提示。按像素设置时，宽高比来自实际尺寸，同时给比例时检查两者一致。 |
| 输出格式 | 接受 PNG/JPEG 偏好，普通输出省略时沿用 PNG。 | 显式格式发送 `generationConfig.responseFormat.image`，`mimeType` 为 `IMAGE_PNG` 或 `IMAGE_JPEG`，`delivery` 为 `INLINE`。省略格式时接受已支持的实际上游类型。 | 采用 `output_format: "png"` 或 `"jpeg"`，普通输出省略时采用上游 JPEG 默认值。 |
| 透明背景 | `background: "transparent"`，本次支持 PNG。 | `generationConfig.imageConfig.background: "TRANSPARENT"`，使用 PNG。 | `background: "transparent"`，需要恰好一张已有 alpha 通道的 PNG 参考图，输出 PNG。 |
| Google 搜索 | 不可用。 | 使用 `tools[].googleSearch.searchTypes` 下的 `webSearch` 和 `imageSearch`。 | 不可用。 |
| 响应 | 解析预期的一张 Base64 图像。 | 检查阻止或结束状态，选取唯一的有效内联输出图像。 | 请求 `response_format: "b64_json"` 和非流式响应，保留关闭水印。省略该模型不支持的顺序出图选项。 |

Seedream 的 `WxH` 检查总像素在 921,600–4,624,220，宽高比在 1:16–16:1，所选模型规则负责合法性。比例提示只在调用者指定时追加一个独立的 `Output aspect ratio: W:H.` 句子。OpenAI 和 Gemini 直接发送原始提示词。各平台按 [实例配置](configuration.md) 绑定部署原生选项。模型能力文档及关注点见 [研究](../research.md)。

对于显式输出格式，三者都检查上游实际内容与请求是否一致。端点拒绝已配置的选项时返回对应的输入或上游错误，根据状态提供端点兼容性提示。Gemini 的显式格式及搜索、透明选项需要在目标 Developer API 端点按 [验证指南](../quickstart.md) 验证。兼容端点若不支持相应字段，应显式报告失败或更改调用选项。

## 共享传输与异形结果

- 采用带截止时间的共享 HTTP 边界处理正常及非成功响应。限制在解压后正文实际流、严格 Base64 校验和精确解码长度。HTTP 状态映射使用固定原因。图像接口请求关闭自动重试及重定向。发送的凭证仅用于绑定的端点。
- 测试适配器用与三个生产平台不同的响应方式完成扩展性验证。模拟上游返回短期 URL，下载仅允许测试配置显式列出的同源 HTTP 地址且不转发上游凭证，沿用共享取消、大小和最终格式校验。覆盖成功、拒绝下载目标、超限、畸形响应及文件保存。首轮发布注册表包含三个平台。
