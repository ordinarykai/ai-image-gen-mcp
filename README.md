# ai-image-gen-mcp

简体中文 | [English](README.en.md) · [MIT](LICENSE)

本项目基于 [shinpr/mcp-image](https://github.com/shinpr/mcp-image)（MIT）继续开发。

通过 Codex、Cursor、Claude Code 或其他 MCP 客户端生成和编辑图片。服务仅负责透传调用者准备好的提示词、调用上游生成或编辑图片，并将结果保存到本地，向客户端返回文件 URI。

服务不内置提示词改写或扩写逻辑。提示词优化方面，服务仅透传 Seedream 的原生优化参数。

已发布到官方 MCP Registry，名称为 `io.github.ordinarykai/ai-image-gen-mcp`，支持 Registry 发现的客户端可以直接搜索到；也可以按下方配置手动添加。

## 功能

- 文生图与有序参考图编辑，一次交付一张图片。
- 平台原生选项由部署环境变量控制：OpenAI 原生质量、Gemini 思考级别、Seedream 提示词优化模式。
- 请求在文件、字节预算和并发名额内执行；工具只返回文件引用和少量元数据。

## 快速开始

需要 Node.js 22.23.4 及更新的 22.x、24.22.1 及更新的 24.x，或 26.12.1 及更高版本，还需要支持 MCP 的客户端和所选服务商的 API 密钥。

**同一时间，当前 MCP 进程只绑定一个平台和一个显式模型。不支持在进程内动态切换、多平台并行路由或多实例并存。如需更换模型或服务商，请直接修改当前 MCP 配置中的 `IMAGE_PROVIDER`、`IMAGE_MODEL` 等环境变量，然后重启客户端。**

`IMAGE_MODEL` 必填。各平台文档列出了可用的模型标识和能力配置。

- [OpenAI](docs/providers/openai.md)
- [Gemini](docs/providers/gemini.md)
- [BytePlus Seedream](docs/providers/seedream.md)

下方的客户端示例通过 `npx -y ai-image-gen-mcp` 下载并启动 npm 上的版本。

### Codex

将以下配置添加到 `~/.codex/config.toml`，并替换密钥与模型占位值。

```toml
[mcp_servers.ai-image-gen-mcp]
command = "npx"
args = ["-y", "ai-image-gen-mcp"]
startup_timeout_sec = 60

[mcp_servers.ai-image-gen-mcp.env]
IMAGE_PROVIDER = "openai"
IMAGE_MODEL = "gpt-image-2.6-flare"
IMAGE_API_KEY = "你的图片 API 密钥"
```

### Cursor

将以下配置添加到全局配置 `~/.cursor/mcp.json` 或项目配置 `.cursor/mcp.json`。

```json
{
  "mcpServers": {
    "ai-image-gen-mcp": {
      "command": "npx",
      "args": ["-y", "ai-image-gen-mcp"],
      "env": {
        "IMAGE_PROVIDER": "openai",
        "IMAGE_MODEL": "gpt-image-2.6-flare",
        "IMAGE_API_KEY": "你的图片 API 密钥"
      }
    }
  }
}
```

### Claude Code

在项目目录运行适用于当前系统的命令，并替换密钥占位值。请勿将 API 密钥提交到版本控制。

**macOS / Linux**

```bash
claude mcp add --env "IMAGE_PROVIDER=openai" --env "IMAGE_MODEL=gpt-image-2.6-flare" --env "IMAGE_API_KEY=你的图片API密钥" --transport stdio ai-image-gen-mcp -- npx -y ai-image-gen-mcp
```

**Windows 原生 PowerShell**

```powershell
claude mcp add --env "IMAGE_PROVIDER=openai" --env "IMAGE_MODEL=gpt-image-2.6-flare" --env "IMAGE_API_KEY=你的图片API密钥" --transport stdio ai-image-gen-mcp -- cmd.exe /d /c npx -y ai-image-gen-mcp
```

在原生 Windows 上使用 Codex 或 Cursor 时，将 `command` 改为 `cmd.exe`，将 `args` 改为 `["/d", "/c", "npx", "-y", "ai-image-gen-mcp"]`。

## 最小调用

配置后重启客户端，直接描述需要的画面：

```text
生成一张陶瓷咖啡杯放在木桌上的产品照片。
```

对应工具调用为：

```json
{"prompt": "A green ceramic cup on a plain desk"}
```

保留需要出现在图片中的文字：

```json
{"prompt": "春日限定主题招贴，标题文字必须原样为“春日限定”"}
```

## 配置选项

配置在启动时读取一次。缺失或无效配置会向 stderr 输出指明变量与改法的简短消息，并以非零状态退出；stdout 仅用于 MCP。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `IMAGE_PROVIDER` | `openai` | 平台，可选 `gemini`、`openai` 或 `seedream` |
| `IMAGE_MODEL` | 无，必填 | 所选端点接受的模型、部署标识或推理端点 ID，最多 128 UTF-8 字节 |
| `IMAGE_MODEL_PROFILE` | 由模型决定 | 已注册模型自动匹配。网关别名须绑定同平台的能力配置，合法取值见 [配置合同](specs/001-multi-platform-refactor/contracts/configuration.md#模型能力配置) |
| `IMAGE_API_KEY` | 无，必填 | 仅发送给该实例绑定端点的凭证 |
| `IMAGE_API_BASE_URL` | 各平台默认地址 | 平台兼容的绝对 HTTP(S) 基础地址，禁止内嵌凭证、查询和片段 |
| `IMAGE_OUTPUT_DIR` | `./image` | 输出目录，绝对路径或相对进程工作目录 |
| `OPENAI_IMAGE_QUALITY` | `auto` | 仅 OpenAI 实例，见 [OpenAI 文档](docs/providers/openai.md) |
| `GEMINI_THINKING_LEVEL` | `medium` | 仅 Gemini 实例，见 [Gemini 文档](docs/providers/gemini.md) |
| `SEEDREAM_OPTIMIZE_PROMPT_MODE` | `standard` | 仅 Seedream 实例，见 [Seedream 文档](docs/providers/seedream.md) |

使用 OpenAI 兼容网关（Relay）时，可在当前 MCP 配置中设置以下环境变量。将地址、模型别名和密钥换成网关提供的值。

```dotenv
IMAGE_PROVIDER=openai
IMAGE_API_BASE_URL=https://relay.example.com/v1
IMAGE_MODEL=relay-image-v2
IMAGE_MODEL_PROFILE=gpt-image-2.6-flare
IMAGE_API_KEY=你的网关密钥
```

服务使用 `gpt-image-2.6-flare` 的能力配置做本地校验，网关收到的模型名为 `relay-image-v2`。基础地址须包含 `/v1` 或网关的等效前缀，详见 [OpenAI 文档](docs/providers/openai.md#端点)。

平台原生变量只能在对应平台的实例上设置，其他平台的原生变量会导致启动失败。`IMAGE_QUALITY` 与 `SKIP_PROMPT_ENHANCEMENT` 已废弃，启动时给出移除提示。

## `generate_image` 参数

`tools/list` 只声明当前绑定模型支持的参数与取值。

| 参数 | 类型 | 说明 |
|---|---|---|
| `prompt` | 字符串，必填 | 完整提示词，去空白后非空，最长 4,000 字符。Seedream 使用尺寸档位或省略尺寸时，会按显式 `aspectRatio` 附加固定比例说明，见 [Seedream 文档](docs/providers/seedream.md#尺寸与比例) |
| `fileName` | 字符串 | 输出叶文件名，`.png`/`.jpg`/`.jpeg` 表达格式偏好 |
| `inputImagePaths` | 字符串数组 | 有序参考图绝对路径，文件须可由 MCP 服务读取 |
| `inputImages` | 对象数组 | 有序内联参考图，每项包含 `mimeType` 和标准 Base64 字符串 `data` |
| `imageSize` | 字符串 | 模型支持的档位或合法像素尺寸，见各平台文档 |
| `aspectRatio` | 字符串 | 模型支持的比例 |
| `transparentBackground` | 布尔值 | 请求原生透明背景，需模型与输出格式支持 |
| `outputFormat` | `png` 或 `jpeg` | 与 `fileName` 扩展名同时给出时须一致 |
| `useGoogleSearch` | 布尔值 | 仅支持搜索的 Gemini 能力配置 |

调用中的 `model`、`provider`、`quality` 及旧的增强字段会被拒绝，并给出指向环境变量与 `prompt` 的迁移提示，且不会访问上游。

提供 `inputImages` 或 `inputImagePaths` 会进入图像编辑模式，两者只能选一项。都省略时执行文生图。参考图的数量、格式和大小以当前模型能力为准。

### 直接传入参考图

支持向 MCP 工具传递会话附件原始数据的 Agent，可以在工具调用时填入 `inputImages`。MCP 无需安装附件插件，也无需将参考图写入磁盘。是否能直接使用粘贴的图片，取决于 Agent 客户端是否能将附件数据交给工具。

下面是 `generate_image` 的参数示例。调用时将占位符替换为原始图片字节的标准 Base64 字符串，保留必要的 `=` 补齐。数组顺序对应提示词里的图一、图二。

```json
{
  "prompt": "用图一作主体参考，图二作构图参考。",
  "inputImages": [
    { "mimeType": "image/png", "data": "<图一的 Base64>" },
    { "mimeType": "image/jpeg", "data": "<图二的 Base64>" }
  ]
}
```

`data` 仅填写 Base64 内容。客户端持有 `data:` URL 时，应先提取 MIME 类型和 Base64 部分。客户端也可以继续通过 `inputImagePaths` 提供参考图。

## 故障排查

- 启动失败时查看 stderr 指明的变量及改法；确认 `IMAGE_MODEL` 非空且与实际端点匹配。
- 使用兼容网关时，用 `IMAGE_MODEL_PROFILE` 把别名绑定到同平台已核验的能力。
- 找不到输入图片时，使用绝对路径并确认服务可读取。支持 PNG、JPEG、WebP，单张最大 10 MiB；Seedream 参考图仅支持 PNG 与 JPEG。
- 参考图总量、并发或内联请求超限时，减少图片数量或压缩参考图。
- 上游请求失败时，查看 `error.message` 里的 HTTP 状态与原因，再看 `error.details` 中可用的 `httpStatus`、`upstreamCode`、`upstreamType` 和 `upstreamMessage`。连接失败时可能提供 `networkCode`（如 `ECONNREFUSED`）。HTTP 401/403 对应 `UPSTREAM_AUTH`，429 对应 `UPSTREAM_RATE_LIMIT`，其他非 2xx 响应对应 `UPSTREAM_FAILURE`。
- 非 2xx 请求会在 stderr 输出一行脱敏 JSON，包含平台、模型、HTTP 状态和可用的上游诊断。可在 MCP 客户端日志中查看。
- 完整工具结果（成功或失败）不超过 2 KiB。公开的上游摘要最多 250 个字符，纯文本或 HTML 摘要最多 200 个字符。凭证、原始请求正文、提示词回显、图片字节和原始上游响应会从诊断中排除。

## 开发与发布

修改源码时，克隆仓库并使用 pnpm 11.24.0 构建。在仓库目录内运行 pnpm 时，会根据 `packageManager` 自动切换到该版本。

```sh
git clone https://github.com/ordinarykai/ai-image-gen-mcp.git
cd ai-image-gen-mcp
pnpm install --frozen-lockfile
pnpm run check:all
```

`pnpm run check:all` 依次检查格式和静态规则、未使用代码和依赖、构建与测试。构建产物为 `dist/index.js`，可在仓库根目录运行 `node dist/index.js`。

发布改动从最新的 `main` 新建功能或修复分支完成。维护者在分支中同步更新 `package.json` 与 `server.json` 的版本（`server.json` 顶层 `version` 与 `packages[0].version` 都要更新），在本地运行检查：

```sh
pnpm install --frozen-lockfile
pnpm run check:all
npm pack --dry-run
```

分支合并到 `main` 后，在 `main` 的最终提交上创建与 `package.json` 版本一致的带注释 tag 并推送：

```sh
git switch main
git pull --ff-only origin main
git tag -a v0.23.3 -m "release: v0.23.3"
git push origin v0.23.3
```

推送 tag 会触发两个工作流。`.github/workflows/publish.yml` 校验 tag 与 `package.json` 版本一致、tag 提交属于 `origin/main`，并强制校验 `server.json` 两处版本与 `package.json` 一致，然后安装依赖、运行 `pnpm run check:all`、检查包内容，并通过 npm Trusted Publishing（OIDC）带 provenance 发布。`.github/workflows/publish-mcp.yml` 等待 npm 版本可见，校验 `server.json` 后使用 GitHub OIDC 将元数据发布到官方 MCP Registry。整个过程不需要 `NPM_TOKEN` 或 Registry token。在 npmjs.com 为 `ordinarykai/ai-image-gen-mcp` 和 `publish.yml` 配置可信发布者，环境名留空。同一版本只能发布一次。

## 许可证

MIT 许可证，详见 [LICENSE](LICENSE)。问题反馈请前往 [GitHub Issues](https://github.com/ordinarykai/ai-image-gen-mcp/issues)。
