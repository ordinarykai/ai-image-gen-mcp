# ai-image-gen-mcp

通过 Codex、Cursor、Claude Code 或其他 MCP 客户端生成和编辑图片。ai-image-gen-mcp 会优化提示词，并调用 Gemini、OpenAI 或 BytePlus Seedream。服务将生成的图片保存在本地，并向客户端返回文件 URI。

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

下方的客户端示例通过 `npx -y ai-image-gen-mcp` 下载并启动 npm 上的版本。

### Codex

先在启动 Codex 的环境中设置 `IMAGE_API_KEY`，值为所选服务商的密钥。在 PowerShell 中，可为当前终端会话设置密钥，再从同一终端启动 Codex。

```powershell
$env:IMAGE_API_KEY = "你的图片 API 密钥"
```

在 Bash 或 Zsh 中使用 `export IMAGE_API_KEY="你的图片 API 密钥"`。从桌面快捷方式启动时，使用操作系统的用户环境变量，并在设置后完全退出并重新打开客户端。

将以下配置添加到 `~/.codex/config.toml`。

```toml
[mcp_servers.ai-image-gen-mcp]
command = "npx"
args = ["-y", "ai-image-gen-mcp"]
startup_timeout_sec = 60
env_vars = ["IMAGE_API_KEY"]

# 使用 Gemini 或 Seedream 时取消注释以下两行，并选择对应的服务商
# [mcp_servers.ai-image-gen-mcp.env]
# IMAGE_PROVIDER = "gemini"
```

`env_vars` 将 Codex 进程中的环境变量转发给 MCP 服务。已有配置如果在 `[mcp_servers.ai-image-gen-mcp.env]` 中填写了 `IMAGE_API_KEY`，迁移时删除该行。该表仍可用于 `IMAGE_PROVIDER` 或 `IMAGE_API_BASE_URL` 等配置。

### Cursor

将以下配置添加到全局配置 `~/.cursor/mcp.json` 或项目配置 `.cursor/mcp.json`，并将密钥占位值替换为所选服务商的密钥。

```json
{
  "mcpServers": {
    "ai-image-gen-mcp": {
      "command": "npx",
      "args": ["-y", "ai-image-gen-mcp"],
      "env": {
        "IMAGE_API_KEY": "你的图片 API 密钥"
      }
    }
  }
}
```

使用 Gemini 或 Seedream 时，在 `env` 中设置 `IMAGE_PROVIDER` 为 `gemini` 或 `seedream`。

在原生 Windows 上配置 Codex 或 Cursor 时，将 `command` 改为 `"cmd.exe"`，将 `args` 改为 `["/d", "/c", "npx", "-y", "ai-image-gen-mcp"]`，由命令解释器执行 npm 提供的 `npx.cmd`。

### Claude Code

在项目目录运行以下命令，并替换密钥占位值。

```bash
claude mcp add --env "IMAGE_API_KEY=你的图片API密钥" --transport stdio ai-image-gen-mcp -- npx -y ai-image-gen-mcp
```

在原生 Windows 上，将 `--` 后面的启动命令改为 `cmd.exe /d /c npx -y ai-image-gen-mcp`。使用 Gemini 或 Seedream 时，提供对应的密钥，并在密钥参数后、`--transport` 前添加 `IMAGE_PROVIDER=gemini` 或 `IMAGE_PROVIDER=seedream`。在服务器名称前添加 `--scope user` 可在所有项目中使用。

请勿将 API 密钥提交到版本控制。配置后重启客户端，并向助手描述要生成或编辑的图片。

```text
生成一张陶瓷咖啡杯放在木桌上的产品照片。
```

## 配置选项

使用自定义端点时，把 `IMAGE_PROVIDER` 设为端点对应的服务商，把 `IMAGE_API_BASE_URL` 设为 API 基础地址，并使用该端点的 `IMAGE_API_KEY`。端点需要兼容所选服务商的协议和项目使用的模型。

| 服务商 | 基础地址示例 | MCP 调用的接口 |
|---|---|---|
| `openai` | `https://relay.example.com/v1` | 图片生成使用 `/images/generations`，编辑使用 `/images/edits`，提示词优化使用 `/responses` |
| `gemini` | `https://relay.example.com` | SDK 自动追加 `/v1beta/models/…:generateContent`，用于生成、编辑和提示词优化 |
| `seedream` | `https://relay.example.com/api/v3` | 生成和编辑使用 `/images/generations`，提示词优化使用 `/responses` |

端点仅提供图片功能时，设置 `SKIP_PROMPT_ENHANCEMENT=true`。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `IMAGE_PROVIDER` | `openai` | 服务商，可选 `gemini`、`openai` 或 `seedream` |
| `IMAGE_API_KEY` | 无 | 当前所选图片服务商的密钥 |
| `IMAGE_API_BASE_URL` | 各服务商的默认地址 | 覆盖 `IMAGE_PROVIDER` 指定服务商的图片生成、编辑及提示词优化基础地址 |
| `IMAGE_OUTPUT_DIR` | `./image` | 生成图片的保存目录，支持绝对路径或相对于 MCP 进程工作目录的路径 |
| `IMAGE_QUALITY` | `balanced` | 质量预设，可选 `fast`、`balanced` 或 `quality` |
| `SKIP_PROMPT_ENHANCEMENT` | `false` | 设为 `true` 可关闭提示词优化 |

请求中的 `provider` 优先于 `IMAGE_PROVIDER`。切换到其他服务商的请求会使用该服务商的默认地址。同一 MCP 实例只读取一个 `IMAGE_API_KEY`，更换服务商时需配置对应的密钥。请求中的 `quality` 可覆盖 `IMAGE_QUALITY`，具体效果和费用取决于服务商。

## `generate_image` 参数

| 参数 | 类型 | 说明 |
|---|---|---|
| `prompt` | 字符串，必填 | 非空的图片描述或编辑要求，最长 4,000 字符 |
| `quality` | 字符串 | `fast`、`balanced` 或 `quality` |
| `provider` | 字符串 | `gemini`、`openai` 或 `seedream` |
| `inputImagePaths` | 字符串数组 | 参考图片的绝对路径。Gemini 最多 14 张，OpenAI 最多 16 张，Seedream 最多 10 张 |
| `fileName` | 字符串 | 输出文件名。OpenAI 和 Seedream 支持用扩展名指定 PNG 或 JPEG |
| `aspectRatio` | 字符串 | 可选 `1:1`、`2:3`、`3:2`、`3:4`、`4:3`、`4:5`、`5:4`、`9:16`、`16:9`、`21:9`、`1:4`、`1:8`、`4:1`、`8:1`。OpenAI 只接受长边与短边之比不超过 3 的选项 |
| `imageSize` | 字符串 | `1K`、`2K` 或 `4K`，可用选项见服务商表格。OpenAI 会按宽高比和像素总数上限调整实际尺寸 |
| `blendImages` | 布尔值 | 为多元素合成添加指导 |
| `maintainCharacterConsistency` | 布尔值 | 保持角色外观一致 |
| `useWorldKnowledge` | 布尔值 | 为历史人物、地标和事实场景补充背景知识 |
| `useGoogleSearch` | 布尔值 | 仅 Gemini 支持 |
| `transparentBackground` | 布尔值 | 通过 Gemini 或 OpenAI 请求透明背景。使用 `.png` 文件名或省略扩展名 |
| `purpose` | 字符串 | 图片用途 |
| `category` | 字符串 | 可选 `photo`、`illustration`、`asset`、`ui-screen`、`graphic-design`、`diagram` 或 `pattern-texture` |

## 故障排查

- 首次启动超时时，在终端运行 `npx -y ai-image-gen-mcp` 完成下载，然后停止该进程并重试客户端。
- 找不到密钥时，检查 MCP 服务环境中是否设置 `IMAGE_API_KEY`，修改后重启客户端。
- 找不到输入图片时，使用绝对路径并确认服务可读取。支持 PNG、JPEG、WebP，单张最大 10 MiB。Seedream 编辑仅支持 PNG 和 JPEG。
- 多张参考图触发 Gemini 的请求大小限制时，减少图片数量或压缩参考图。20 MB 上限按编码后的完整请求计算。
- 请求被拒绝时，检查服务商支持的图片尺寸、账户权限、配额和速率限制。`useGoogleSearch` 仅适用于 Gemini，Seedream 不支持 4K。

## 图片生成提示词 Skill

可以安装 [image-prompt-guide](https://github.com/ordinarykai/skills/blob/main/skills/image-prompt-guide/SKILL.md)，用于编写和优化图片生成与编辑的提示词。

```sh
npx skills add ordinarykai/skills --skill image-prompt-guide
```

## 开发与发布

修改源码时，克隆仓库并使用 pnpm 11.24.0 构建。

```sh
git clone https://github.com/ordinarykai/ai-image-gen-mcp.git
cd ai-image-gen-mcp
pnpm install --frozen-lockfile
pnpm run build
```

构建后可在仓库根目录运行 `node dist/index.js`。提交或发布前，在本地运行 `pnpm run check:all`。这个命令依次检查代码格式和静态规则、检查未使用的代码和依赖、构建项目并运行测试。

维护者发布新版本时，同步更新 `package.json` 的版本和 `server.json` 中的两处版本，再在干净的检出目录中运行以下命令检查并发布 npm 包。

```sh
pnpm install --frozen-lockfile
pnpm run check:all
npm pack --dry-run
npm publish --access public
```

## 许可证

MIT 许可证，详见 [LICENSE](LICENSE)。问题反馈请前往 [GitHub Issues](https://github.com/ordinarykai/ai-image-gen-mcp/issues)。
