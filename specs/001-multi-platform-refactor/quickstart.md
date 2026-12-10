# 验证指南：多平台生图服务重构

这里的命令用于重构实现后的验收。常规回归使用回环端点、临时目录和测试凭证。真实平台与客户端的验证单独记录。

## 环境与构建

使用 `.nvmrc` 指定的 Node.js 22.23.4 和 `package.json` 指定的 pnpm。运行以下命令时位于仓库根目录。

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm run check:all
```

预期 Node 输出 `v22.23.4`，安装、Biome、Knip、构建及测试全部退出 `0`，CLI 构建产物为 `dist/index.js`。README 的安装和最小运行示例应能独立复现。

## 本地验收

以下命令从完整检查中单独运行服务端验收。三平台矩阵先编译 CLI，再用真实 stdio 子进程连接回环 HTTP 上游。矩阵覆盖握手、工具能力、文本生图、单图编辑、有序多图编辑和打开保存的文件。

```sh
pnpm run build
pnpm exec vitest run src/__tests__ src/server/__tests__ src/business/__tests__ src/utils/__tests__/config.test.ts
```

| 场景 | 输入和预期 |
| --- | --- |
| 显式部署 | 以缺失或空模型、废弃环境变量、不支持的原生值、未知且无配置的模型分别启动。stderr 指明修复方法、退出状态非零、模拟上游零请求。分别以三个平台启动一次，`tools/list` 只声明该实例可用字段和值。 |
| 绑定和迁移 | 以已识别的模型和带配置的端点别名分别生成。上游准确收到各自的 `IMAGE_MODEL`。直接发送旧 `model`、`provider`、`quality` 和增强字段，均收到可执行提示且零上游请求。 |
| 三平台矩阵 | 每个平台依次执行文本生图、单图编辑、有序多图编辑，并观察自定义路径、认证头、模型、提示词及参考图顺序。每条成功恰有一次图像请求和零次文字请求，实际文件可打开。验证平台原生默认和有效覆盖。OpenAI 逐一覆盖 `auto`、`low`、`medium`、`high`、`xhigh`、`max` 和省略。 |
| 模型原生选项 | 验证支持的尺寸、比例、PNG/JPEG、透明及 Gemini 搜索。非法组合在上游前失败。Gemini 捕获显式 PNG/JPEG 的 `responseFormat.image` 与搜索字段。Seedream 验证单张有 alpha 的 PNG 编辑、非透明输入、多图与 JPEG 冲突。宽高比测试区分原生参数和建议。 |
| 文件和预算 | 使用两个有效参考图、第二个文件缺失、混合格式、超限输入、等待期间文件变化、含 Unicode 或空格的长路径、一般同名覆盖及预先存在的符号链接。所有无效的前置场景中上游零请求。文件 URI 解码后等于真实路径。 |
| 队列和取消 | 提交至少两个可同时活动的小任务，再提交超过字节或槽位上限的任务。验证队列、队满 `BUSY`、等待中取消、上游阶段取消、总超时及写入失败。提交前失败保留旧文件并清理本次临时文件。观察上游断开和下一条请求成功以证明容量归还。 |
| 有界上游与客户端结果 | 模拟无图片、签名正确但截断、恶意 `Content-Length`、分块超限、解压后超限、无效 Base64、实际 MIME 冲突和超长错误。响应或保存失败时无残留。成功和失败对整个 `CallToolResult` 计算 UTF-8 字节均 ≤2,048，且搜索不到上游错误、提示词或图像字节中的测试标记。 |
| 扩展接入 | 通过相同注册入口加入仅测试使用的 URL 返回平台。验证合法下载、未授权下载地址、下载大小、文件保存和错误行为。再次执行原有三平台矩阵。 |

## 进程性能复测

由实现阶段添加可针对两个构建入口运行的 `src/tests/measureImageMcp.mjs`。基准脚本作为独立客户端启动 MCP 子进程和回环上游。以下命令使用 Git Bash，在当前工作树之外创建一个尚不存在的基线目录。两个构建使用同一 Node 版本。

```sh
git worktree add --detach ../ai-image-gen-mcp-baseline acdacd4
pnpm --dir ../ai-image-gen-mcp-baseline install --frozen-lockfile
pnpm --dir ../ai-image-gen-mcp-baseline run build
pnpm run build
node src/tests/measureImageMcp.mjs --baseline ../ai-image-gen-mcp-baseline/dist/index.js --candidate dist/index.js --samples 10
```

- 两个版本使用相同的 OpenAI 模型和本地回环端点。旧版使用选中同一模型的旧质量配置及 `SKIP_PROMPT_ENHANCEMENT=true`，新版使用 `IMAGE_MODEL`。用同一套合法 PNG 夹具。每次编辑八张 2 MiB 参考图，同一组使用独立文件名。上游完整消耗请求并返回固定的合法小图。
- 每个样本启动独立子进程，按轮次交替测量基线与候选的单次编辑和四并发编辑。冷启动从创建进程到收到 `initialize` 回复，合并两种负载的启动样本计算中位数。包下载步骤在测量前完成。
- 报告仅 MCP 子进程的峰值 RSS、成功数、单次和并发总耗时、等待时间以及 p50/p95 延迟。峰值优先取进程最高水位并用相同频率的采样核对。新版等待时间使用测试观测点，审计版无准入队列，标记其等待指标不可用。
- 所有调用须成功。用各场景多次样本的峰值 RSS 中位数比较，单次 ≤ 基线，四次并发 ≤ 基线的 80%，冷启动中位数 ≤ 基线的 110%。输出原始样本及比值，记录运行时、机器、两个版本和夹具哈希。

## 真实端点和宿主

按 README 配置 MCP 客户端，填入所测平台的 `IMAGE_PROVIDER`、`IMAGE_MODEL`、`IMAGE_API_KEY` 和一个短的本机 `IMAGE_OUTPUT_DIR`。使用兼容端点时添加 `IMAGE_API_BASE_URL`，有别名时按 [配置合同](contracts/configuration.md) 填写能力配置。重启后确认 `generate_image` 可见。

1. 使用直接调用方式，提交 `{"prompt":"A green ceramic cup on a plain desk"}`。打开返回 `resource.uri`，核对名称、实际像素内容及格式。
2. 在支持 Skill 的客户端按 README 安装 `image-prompt-guide`。让客户端生成写有 `"春日限定"` 的招贴，并把提交给工具的提示词与最终文件分开核对。再提供主图和字体参考图，要求只更改主图标题，观察传入顺序、提示词中各图职责和输出文件。用模拟平台验收精确提示词和调用次数，在真实平台另记生成内容及宿主可用性。
3. 分别核验 OpenAI 自定义端点的有序 multipart、Gemini Developer API 的搜索及显式 PNG/JPEG、Seedream 单图 alpha 编辑。检查目标服务版本和配置成功与否，记录兼容端点实际接受的字段。验证 README 可以访问三个独立平台文档，并从其最小示例完成凭证、模型、默认选项和功能用法配置。
