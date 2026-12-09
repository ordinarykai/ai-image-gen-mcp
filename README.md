# ai-image-gen-mcp

通过 Codex、Cursor、Claude Code 或其他 MCP 客户端生成和编辑图片。ai-image-gen-mcp 会优化提示词，并调用 Gemini、OpenAI 或 BytePlus Seedream。生成的图片会保存在本地并返回给助手。

## 功能

简短请求会根据图片用途补充必要的视觉细节，例如照片的光线和视角、海报的版式，同时保留原始意图和图片中的文字。设置 `SKIP_PROMPT_ENHANCEMENT=true` 可关闭提示词优化。

## 快速开始

需要 Node.js 22.23.4 及更新的 22.x、24.22.1 及更新的 24.x，或 26.12.1 及更高版本。还需要支持 MCP 的客户端和所选服务商的 API 密钥。

| 服务商 | 图片尺寸 | 输出格式 | 配置 |
|---|---|---|---|
| Gemini | 1K、2K、4K | 自动 | [获取密钥](https://aistudio.google.com/apikey)，设置 `IMAGE_PROVIDER=gemini` 和 `IMAGE_API_KEY` |
| OpenAI（默认） | 1K、2K、4K | PNG 或 JPEG | [获取密钥](https://platform.openai.com/api-keys)，设置 `IMAGE_API_KEY` |
| BytePlus Seedream | 1K、2K | PNG 或 JPEG | [获取 AP 区域密钥](https://console.byteplus.com/ark/region:ark+ap-southeast-1/apikey)，设置 `IMAGE_PROVIDER=seedream` 和 `IMAGE_API_KEY` |

仅 Gemini 支持 Google Search grounding。OpenAI 可能要求组织先完成验证。

### npm 启动

可使用 `npx -y ai-image-gen-mcp` 启动 npm 上的版本。在下面的客户端配置中，将命令设为 `npx`，参数设为 `["-y", "ai-image-gen-mcp"]`。

### 从源码构建

源码构建使用 pnpm 11.24.0。

```bash
git clone https://github.com/ordinarykai/ai-image-gen-mcp.git
cd ai-image-gen-mcp
pnpm install --frozen-lockfile
pnpm run build
```

以下示例中的 `/absolute/path/to/ai-image-gen-mcp` 请替换为克隆目录的绝对路径。

### Codex

在 `~/.codex/config.toml` 中添加：

```toml
[mcp_servers.ai-image-gen-mcp]
command = "node"
args = ["/absolute/path/to/ai-image-gen-mcp/dist/index.js"]

[mcp_servers.ai-image-gen-mcp.env]
IMAGE_API_KEY = "你的图片 API 密钥"
# 使用 Gemini 或 Seedream 时取消注释并选择服务商
# IMAGE_PROVIDER = "gemini"
```

### Cursor

在全局配置 `~/.cursor/mcp.json` 或项目配置 `.cursor/mcp.json` 中添加：

```json
{
  "mcpServers": {
    "ai-image-gen-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/ai-image-gen-mcp/dist/index.js"],
      "env": {
        "IMAGE_API_KEY": "你的图片 API 密钥"
      }
    }
  }
}
```

使用 Gemini 或 Seedream 时，在 `env` 中设置 `IMAGE_PROVIDER` 为 `gemini` 或 `seedream`。

### Claude Code

在项目目录运行：

```bash
claude mcp add ai-image-gen-mcp --env IMAGE_API_KEY=你的图片API密钥 -- node "/absolute/path/to/ai-image-gen-mcp/dist/index.js"
```

添加 `--scope user` 可在所有项目中使用。请勿将 API 密钥提交到版本控制。省略 `IMAGE_OUTPUT_DIR` 时，图片保存到 MCP 进程工作目录下的 `image`。当客户端以会话工程为工作目录启动服务时，该路径就是工程根目录下的 `image`。

配置后重启 MCP 客户端，并向助手描述要生成或编辑的图片，例如：

```text
生成一张陶瓷咖啡杯放在木桌上的产品照片。
```

## 配置选项

使用 OpenAI 兼容中转站时，在 MCP 服务环境中设置 IMAGE_API_BASE_URL，例如 https://relay.example.com/v1，并将 IMAGE_API_KEY 设为中转站的密钥。此地址供图片生成、编辑和提示词优化使用。中转站仅支持图片接口时，设置 SKIP_PROMPT_ENHANCEMENT=true。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `IMAGE_PROVIDER` | `openai` | 服务商：`gemini`、`openai` 或 `seedream` |
| `IMAGE_API_KEY` | 无 | 当前所选图片服务商的密钥 |
| `IMAGE_OUTPUT_DIR` | `./image` | 生成图片的保存目录 |
| `IMAGE_QUALITY` | `balanced` | 质量预设：`fast`、`balanced` 或 `quality` |
| `SKIP_PROMPT_ENHANCEMENT` | `false` | 设为 `true` 可关闭提示词优化 |

更换服务商时需为该服务商设置对应的 `IMAGE_API_KEY`。请求中的 `provider` 参数优先于 `IMAGE_PROVIDER`。质量预设也可通过单次请求的 `quality` 参数覆盖。较高质量设置通常耗时更长，费用可能更高。

## `generate_image` 参数

| 参数 | 类型 | 说明 |
|---|---|---|
| `prompt` | 字符串，必填 | 图片描述或编辑要求 |
| `quality` | 字符串 | `fast`、`balanced` 或 `quality` |
| `provider` | 字符串 | `gemini`、`openai` 或 `seedream` |
| `inputImagePaths` | 字符串数组 | 编辑图片的绝对路径 |
| `fileName` | 字符串 | 输出文件名；OpenAI 和 Seedream 支持用扩展名指定 PNG 或 JPEG |
| `aspectRatio` | 字符串 | 支持 `1:1`、`2:3`、`3:2`、`3:4`、`4:3`、`4:5`、`5:4`、`9:16`、`16:9`、`21:9`、`1:4`、`1:8`、`4:1`、`8:1` |
| `imageSize` | 字符串 | `1K`、`2K` 或 `4K`，具体取决于服务商 |
| `blendImages` | 布尔值 | 为多元素合成添加指导 |
| `maintainCharacterConsistency` | 布尔值 | 保持角色外观一致 |
| `useWorldKnowledge` | 布尔值 | 为历史人物、地标和事实场景补充背景知识 |
| `useGoogleSearch` | 布尔值 | 仅 Gemini 支持 |
| `transparentBackground` | 布尔值 | Gemini 和 OpenAI 支持透明背景 PNG |
| `purpose` | 字符串 | 图片用途 |
| `category` | 字符串 | 类别：照片、插画、素材、界面、平面设计、图表或图案纹理 |

## 故障排查

- 找不到密钥时，检查 MCP 服务环境中是否设置 `IMAGE_API_KEY`，修改后重启客户端。
- 找不到输入图片时，使用绝对路径并确认服务可读取。支持 PNG、JPEG、WebP，单张最大 10 MiB。Seedream 编辑仅支持 PNG 和 JPEG。
- 请求被拒绝时，检查服务商支持的图片尺寸、账户权限、配额和速率限制。`useGoogleSearch` 仅适用于 Gemini，Seedream 不支持 4K。

## 图片生成提示词 Skill

可以安装 [image-prompt-guide](https://skills.sh/ordinarykai/skills/image-prompt-guide)，用于编写和优化图片生成与编辑的提示词。

```sh
npx skills add ordinarykai/skills --skill image-prompt-guide
```

## 开发与发布

提交或发布前，在本地运行 `pnpm run check:all`。这个命令依次检查代码格式、未使用的代码和依赖，构建项目并运行测试。

维护者发布新版本时，同步更新 `package.json` 的版本和 `server.json` 中的两处版本，再在干净的检出目录中运行以下命令检查并发布 npm 包。

```sh
pnpm install --frozen-lockfile
pnpm run check:all
npm pack --dry-run
npm publish --access public
```

## 许可证

MIT 许可证，详见 [LICENSE](LICENSE)。问题反馈请前往 [GitHub Issues](https://github.com/ordinarykai/ai-image-gen-mcp/issues)。
