# OpenAI 图片实例

## 凭证与模型

```sh
IMAGE_PROVIDER=openai
IMAGE_MODEL=gpt-image-2.6-flare
IMAGE_API_KEY=你的密钥
```

`IMAGE_MODEL` 必填。当前在售能力配置支持四个模型，均免 `IMAGE_MODEL_PROFILE`：

| 模型 | 尺寸档位 | 定位 |
| --- | --- | --- |
| `gpt-image-2.6-flare` | `1K` / `2K` / `4K` | 2.6 系列，支持 4K |
| `gpt-image-2.6-sunburst` | `1K` / `2K` / `4K` | 2.6 系列，编辑精度优先 |
| `gpt-image-2.5-flare` | `1K` / `2K` | 2.5 系列；官方标注 2560×1440 以上为实验性 |
| `gpt-image-2.5-sunburst` | `1K` / `2K` | 2.5 系列，编辑精度优先 |

四者共用文生图与有序 multipart 编辑能力，原生质量取值域相同。已停用的 `gpt-image-1`、`gpt-image-1-mini`、`gpt-image-1.5` 不再注册。使用兼容网关别名时，用 `IMAGE_MODEL_PROFILE` 绑定到同平台能力，上游仍收到 `IMAGE_MODEL` 原值：

```sh
IMAGE_MODEL=relay-image-v2
IMAGE_MODEL_PROFILE=gpt-image-2.6-flare
```

## 端点

省略 `IMAGE_API_BASE_URL` 时使用 `https://api.openai.com/v1`。自定义值需包含 `/v1` 或网关等效前缀；服务追加 `/images/generations`（文生图）或 `/images/edits`（编辑），凭证以 `Authorization: Bearer …` 发送，禁止重定向与重试。

## 最小调用

使用上面的 `gpt-image-2.6-flare` 配置启动实例后，向 `generate_image` 传入以下参数。省略质量环境变量时发送 `auto`，省略尺寸、比例及格式时生成 1024 × 1024 的 PNG。

```json
{"prompt":"木桌上的绿色陶瓷咖啡杯"}
```

## 原生质量

`OPENAI_IMAGE_QUALITY` 取 `auto`、`low`、`medium`、`high`、`xhigh`、`max`，默认 `auto` 并显式发送给上游。省略变量使用默认，设置为不支持的值会在本地启动失败。旧 `IMAGE_QUALITY` 与调用中的 `quality` 已废弃。

## 尺寸、比例与格式

`imageSize` 取值取决于所选模型：2.6 系列支持 `1K`、`2K`、`4K`，2.5 系列仅 `1K`、`2K`。`aspectRatio` 取能力表列出的比例。服务按所选比例换算为原生像素尺寸：短边与长边按 16 对齐，单边不超过 3,840，总像素在 655,360 至 8,294,400 之间，长短边比不超过 3。省略时沿用 1K、1:1 行为。

`outputFormat` 或文件名扩展名可选 `png`、`jpeg`；两者同时给出必须一致。普通输出省略时沿用 PNG。透明背景需 `transparentBackground: true` 且输出 PNG，服务发送 `background: "transparent"`。

## 编辑

提供 `inputImagePaths` 或 `inputImages` 即为编辑。最多 16 张，支持 PNG、JPEG、WebP，顺序保持不变，经 SDK 流式 multipart 提交给 `/images/edits`，提示词原样发送。单图与多图使用同一路径。

## 常见错误

- 模型缺失、空白、含 URL 分隔符，或未知别名缺少 `IMAGE_MODEL_PROFILE`：启动失败，上游零请求。
- `OPENAI_IMAGE_QUALITY` 使用了不支持的值：启动失败并指明该变量。
- 输出格式与文件名冲突、比例或尺寸超界、JPEG 请求透明背景：上游前返回短错误。
- HTTP 401/403 与 429 分别映射为认证与限流错误；其他状态映射为通用上游失败。响应体不进入工具结果。
