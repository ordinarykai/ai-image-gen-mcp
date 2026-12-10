# BytePlus Seedream 图片实例

## 凭证与模型

```sh
IMAGE_PROVIDER=seedream
IMAGE_MODEL=dola-seedream-5-0-pro-260628
IMAGE_API_KEY=你的 AP 区域密钥
```

当前在售能力配置共五个模型，均免 `IMAGE_MODEL_PROFILE`：

| 模型 | 尺寸档位 | 输出格式 | 优化模式 |
| --- | --- | --- | --- |
| `dola-seedream-5-0-pro-260628` | `1K` / `1.5K` / `2K` + 像素尺寸 | `png` / `jpeg` | `standard` / `fast` |
| `doubao-seedream-5-0-flash-260915` | `1K` / `1.5K` / `2K` | `png` / `jpeg` | 仅 `standard` |
| `doubao-seedream-5-0-260128` | `2K` / `3K` / `4K` | `png` / `jpeg` | 仅 `standard` |
| `doubao-seedream-4-5-251128` | `2K` / `4K` | 仅 `jpeg` | 仅 `standard` |
| `doubao-seedream-4-0-250828` | `1K` / `2K` / `4K` | 仅 `jpeg` | `standard` / `fast` |

国内模型走火山方舟端点（见下）。ModelArk 推理端点 ID 或网关别名需用 `IMAGE_MODEL_PROFILE` 绑定到同平台能力；上游始终收到 `IMAGE_MODEL` 原值。

## 端点

省略 `IMAGE_API_BASE_URL` 时使用 `https://ark.ap-southeast.bytepluses.com/api/v3`（海外 BytePlus）。国内火山方舟的 `doubao-*` 模型需显式设置 `IMAGE_API_BASE_URL=https://ark.cn-beijing.volces.com/api/v3`。服务追加 `/images/generations`，以 `Authorization: Bearer …` 发送，禁用重定向与重试。请求包含 `response_format: "b64_json"` 与 `stream: false`，保留关闭水印设置。

## 原生提示词优化

`SEEDREAM_OPTIMIZE_PROMPT_MODE` 取 `standard`（默认）与 `fast`，作为同一次图像请求的 `optimize_prompt_options.mode`。仅 `dola-seedream-5-0-pro-260628` 与 `doubao-seedream-4-0-250828` 接受 `fast`；其余模型设置为 `fast` 会在本地启动失败。旧 `IMAGE_QUALITY` 已废弃。

`optimize_prompt_options` 是上游的图像内优化开关，不是本服务修改提示词；服务发送的提示词保持调用者原文。

## 尺寸与比例

`imageSize` 的档位按模型而定（见上表）：仅 `dola-seedream-5-0-pro-260628` 另外接受合法像素尺寸 `WxH`。省略尺寸时由上游选择 2K。像素尺寸的总像素须在 921,600 至 4,624,220 之间，宽高比在 1:16 至 16:1 之间。

使用档位或省略尺寸时，显式 `aspectRatio` 会在提示词末尾追加一条建议性句子 `Output aspect ratio: W:H.`。使用合法像素尺寸时，宽高比由尺寸本身决定，不再追加建议。

## 格式与透明编辑

`outputFormat` 按模型而定（见上表）：4.5 与 4.0 仅接受 `jpeg`，其余接受 `png` 或 `jpeg`，映射为 `output_format`。普通输出省略时采用上游默认值；显式 PNG 时返回并校验 PNG。

`transparentBackground: true` 要求恰好一张带 alpha 通道的 PNG 参考图，服务发送 `background: "transparent"` 并要求 PNG 输出。非透明输入、多图或不带 alpha 的 PNG 会在上游前失败。

## 编辑

提供 `inputImagePaths` 即为编辑。最多 10 张，仅支持 PNG 与 JPEG。单张用数据 URL 字符串，多张用有序数据 URL 数组，顺序保持不变。

## 常见错误

- 未知模型缺少 `IMAGE_MODEL_PROFILE`：启动失败，上游零请求。
- `SEEDREAM_OPTIMIZE_PROMPT_MODE` 非法或在其他平台实例上设置：启动失败。
- 非法像素尺寸、比例冲突、透明编辑参考图不符：上游前返回短错误。
- HTTP 401/403、429 分别映射为认证与限流错误；上游响应体不进入工具结果。
