# ai-image-gen-mcp

[简体中文](README.md) | English · [MIT](LICENSE)

This project is based on [shinpr/mcp-image](https://github.com/shinpr/mcp-image) (MIT).

Generate and edit images from Codex, Cursor, Claude Code or any other MCP client. The server only forwards the prompt prepared by the caller, calls the upstream image generation or editing API, saves the result locally and returns a file URI to the client.

The server does not rewrite or expand prompts. For prompt optimization it only passes through Seedream's native optimization parameter.

Published in the official MCP Registry as `io.github.ordinarykai/ai-image-gen-mcp`, so clients that support registry discovery can find it there. You can still configure it manually as shown below.

## Features

- Text-to-image generation and editing with ordered reference images, delivering one image per call.
- Platform-native options are controlled by deployment environment variables: OpenAI native quality, Gemini thinking level and Seedream prompt optimization mode.
- Requests run within file, byte-budget and concurrency limits; tools return only file references and a small amount of metadata.

## Quick start

Requires Node.js 22.23.4 or newer 22.x, 24.22.1 or newer 24.x, or 26.12.1 and later, plus an MCP-capable client and an API key for the selected provider.

**At any one time, the current MCP process is bound to one platform and one explicit model. Dynamic switching inside a process, parallel multi-platform routing and multiple coexisting instances are not supported. To change the model or provider, edit `IMAGE_PROVIDER`, `IMAGE_MODEL` and the related environment variables in the current MCP configuration, then restart the client.**

`IMAGE_MODEL` is required. The provider guides list available model identifiers and capability profiles. These guides are currently available in Chinese:

- [OpenAI](docs/providers/openai.md)
- [Gemini](docs/providers/gemini.md)
- [BytePlus Seedream](docs/providers/seedream.md)

The client examples below download and launch the npm package through `npx -y ai-image-gen-mcp`.

### Codex

Add the following configuration to `~/.codex/config.toml` and replace the API key and model placeholders.

```toml
[mcp_servers.ai-image-gen-mcp]
command = "npx"
args = ["-y", "ai-image-gen-mcp"]
startup_timeout_sec = 60

[mcp_servers.ai-image-gen-mcp.env]
IMAGE_PROVIDER = "openai"
IMAGE_MODEL = "gpt-image-2.6-flare"
IMAGE_API_KEY = "your image API key"
```

### Cursor

Add the following configuration to the global `~/.cursor/mcp.json` or project-level `.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "ai-image-gen-mcp": {
      "command": "npx",
      "args": ["-y", "ai-image-gen-mcp"],
      "env": {
        "IMAGE_PROVIDER": "openai",
        "IMAGE_MODEL": "gpt-image-2.6-flare",
        "IMAGE_API_KEY": "your image API key"
      }
    }
  }
}
```

### Claude Code

Run the command for your system in the project directory and replace the API key placeholder. Do not commit API keys to version control.

**macOS / Linux**

```bash
claude mcp add --env "IMAGE_PROVIDER=openai" --env "IMAGE_MODEL=gpt-image-2.6-flare" --env "IMAGE_API_KEY=your-image-api-key" --transport stdio ai-image-gen-mcp -- npx -y ai-image-gen-mcp
```

**Windows PowerShell**

```powershell
claude mcp add --env "IMAGE_PROVIDER=openai" --env "IMAGE_MODEL=gpt-image-2.6-flare" --env "IMAGE_API_KEY=your-image-api-key" --transport stdio ai-image-gen-mcp -- cmd.exe /d /c npx -y ai-image-gen-mcp
```

When using Codex or Cursor on native Windows, change `command` to `cmd.exe` and `args` to `["/d", "/c", "npx", "-y", "ai-image-gen-mcp"]`.

## Minimal call

Restart the client after configuring it, then describe the image you need:

```text
Generate a product photo of a ceramic coffee cup on a wooden table.
```

The corresponding tool call is:

```json
{"prompt": "A green ceramic cup on a plain desk"}
```

To keep text in the image, specify it explicitly:

```json
{"prompt": "A spring limited-edition poster; the title text must read exactly \"Spring Limited\""}
```

## Configuration options

Configuration is read once at startup. Missing or invalid configuration prints a short message to stderr naming the variable and how to fix it, then exits with a non-zero status; stdout is reserved for MCP.

| Variable | Default | Description |
|---|---|---|
| `IMAGE_PROVIDER` | `openai` | Platform: `gemini`, `openai` or `seedream` |
| `IMAGE_MODEL` | None; required | Model, deployment identifier or inference endpoint ID accepted by the chosen endpoint, at most 128 UTF-8 bytes |
| `IMAGE_MODEL_PROFILE` | Determined by the model | Registered models match automatically. Gateway aliases must be bound to a capability profile for the same platform; valid values are listed in the [configuration contract](specs/001-multi-platform-refactor/contracts/configuration.md#模型能力配置) (Chinese) |
| `IMAGE_API_KEY` | None; required | Credential sent only to the endpoint bound to this instance |
| `IMAGE_API_BASE_URL` | Provider default | Platform-compatible absolute HTTP(S) base URL; embedded credentials, queries and fragments are forbidden |
| `IMAGE_OUTPUT_DIR` | `./image` | Output directory, either absolute or relative to the process working directory |
| `OPENAI_IMAGE_QUALITY` | `auto` | OpenAI instances only; see the [OpenAI guide](docs/providers/openai.md) (Chinese) |
| `GEMINI_THINKING_LEVEL` | `medium` | Gemini instances only; see the [Gemini guide](docs/providers/gemini.md) (Chinese) |
| `SEEDREAM_OPTIMIZE_PROMPT_MODE` | `standard` | Seedream instances only; see the [Seedream guide](docs/providers/seedream.md) (Chinese) |

When using an OpenAI-compatible gateway (relay), set the following environment variables in the current MCP configuration. Replace the URL, model alias and key with the values provided by the gateway.

```dotenv
IMAGE_PROVIDER=openai
IMAGE_API_BASE_URL=https://relay.example.com/v1
IMAGE_MODEL=relay-image-v2
IMAGE_MODEL_PROFILE=gpt-image-2.6-flare
IMAGE_API_KEY=your-gateway-key
```

The server uses the `gpt-image-2.6-flare` capability profile for local validation, while the gateway receives the model name `relay-image-v2`. The base URL must include `/v1` or the gateway's equivalent prefix; see the [OpenAI guide](docs/providers/openai.md#端点) (Chinese) for details.

Provider-native variables can only be set on instances of the corresponding platform; a native variable for another platform makes startup fail. `IMAGE_QUALITY` and `SKIP_PROMPT_ENHANCEMENT` are deprecated and produce a removal hint at startup.

## `generate_image` parameters

`tools/list` only declares the parameters and values supported by the currently bound model.

| Parameter | Type | Description |
|---|---|---|
| `prompt` | String, required | Complete prompt, non-empty after trimming, at most 4,000 characters. When Seedream uses a size preset or omits the size, a fixed ratio note is appended based on an explicit `aspectRatio`; see the [Seedream guide](docs/providers/seedream.md#尺寸与比例) (Chinese) |
| `fileName` | String | Output leaf file name; `.png`/`.jpg`/`.jpeg` expresses the format preference |
| `inputImagePaths` | String array | Ordered absolute paths to reference images; the files must be readable by the MCP server |
| `inputImages` | Object array | Ordered inline reference images; each item contains `mimeType` and a standard Base64 string `data` |
| `imageSize` | String | Preset or valid pixel dimensions supported by the model; see each provider guide |
| `aspectRatio` | String | Aspect ratio supported by the model |
| `transparentBackground` | Boolean | Request a native transparent background; requires model and output format support |
| `outputFormat` | `png` or `jpeg` | Must match the `fileName` extension when both are provided |
| `useGoogleSearch` | Boolean | Only for Gemini capability profiles that support search |

The `model`, `provider`, `quality` and legacy enhancement fields in a call are rejected with migration hints pointing to environment variables and `prompt`, and the upstream is never contacted.

Providing `inputImages` or `inputImagePaths` enters image editing mode; only one of them may be used. Omitting both performs text-to-image generation. Reference image count, format and size are limited by the current model's capabilities.

### Passing reference images inline

Agents that can pass raw conversation attachment data to MCP tools can fill in `inputImages` when calling the tool. MCP needs no attachment plugin and the reference images do not need to be written to disk. Whether pasted images can be used directly depends on whether the agent client can hand attachment data to the tool.

Below is an example of `generate_image` arguments. Replace the placeholders with the standard Base64 encoding of the raw image bytes, keeping the required `=` padding. The array order corresponds to "image one" and "image two" in the prompt.

```json
{
  "prompt": "Use image one as the subject reference and image two as the composition reference.",
  "inputImages": [
    { "mimeType": "image/png", "data": "<Base64 of image one>" },
    { "mimeType": "image/jpeg", "data": "<Base64 of image two>" }
  ]
}
```

`data` contains only the Base64 payload. If the client has a `data:` URL, extract the MIME type and Base64 part first. Clients can also continue to provide reference images through `inputImagePaths`.

## Troubleshooting

- If startup fails, check the variable and fix named on stderr; make sure `IMAGE_MODEL` is non-empty and matches the actual endpoint.
- When using a compatible gateway, use `IMAGE_MODEL_PROFILE` to bind the alias to a verified capability profile for the same platform.
- If an input image cannot be found, use an absolute path and make sure the server can read it. PNG, JPEG and WebP are supported, up to 10 MiB per image; Seedream reference images support only PNG and JPEG.
- If the reference image total, concurrency or inline request limit is exceeded, reduce the number of images or compress them.
- When an upstream request fails, check the HTTP status and reason in `error.message`, then the available `httpStatus`, `upstreamCode`, `upstreamType` and `upstreamMessage` fields in `error.details`. Connection failures may provide `networkCode` (for example `ECONNREFUSED`). HTTP 401/403 maps to `UPSTREAM_AUTH`, 429 to `UPSTREAM_RATE_LIMIT`, and other non-2xx responses to `UPSTREAM_FAILURE`.
- Non-2xx requests print one line of redacted JSON to stderr with the platform, model, HTTP status and available upstream diagnostics. It can be viewed in the MCP client logs.
- A complete tool result (success or failure) is at most 2 KiB. Public upstream summaries are at most 250 characters, and plain-text or HTML summaries at most 200 characters. Credentials, raw request bodies, echoed prompts, image bytes and raw upstream responses are excluded from diagnostics.

## Development and release

To modify the source, clone the repository and build with pnpm 11.24.0. Inside the repository directory, pnpm automatically switches to that version according to `packageManager`.

```sh
git clone https://github.com/ordinarykai/ai-image-gen-mcp.git
cd ai-image-gen-mcp
pnpm install --frozen-lockfile
pnpm run check:all
```

`pnpm run check:all` runs formatting and lint rules, unused-code and dependency checks, the build and the tests in order. The build output is `dist/index.js`, which can be launched from the repository root with `node dist/index.js`.

Make release changes on a new feature or fix branch created from the latest `main`. On that branch, maintainers update the version in both `package.json` and `server.json` (both the top-level `version` and `packages[0].version` in `server.json` must be updated), then run the checks locally:

```sh
pnpm install --frozen-lockfile
pnpm run check:all
npm pack --dry-run
```

After the branch is merged into `main`, create an annotated tag matching `package.json` on the final commit on `main` and push the tag:

```sh
git switch main
git pull --ff-only origin main
git tag -a v0.23.3 -m "release: v0.23.3"
git push origin v0.23.3
```

The tag push runs two workflows. `.github/workflows/publish.yml` verifies that the tag matches `package.json`, that the tagged commit belongs to `origin/main`, and that both versions in `server.json` match `package.json`; it then installs dependencies, runs `pnpm run check:all`, checks the package contents, and publishes to npm with Trusted Publishing (OIDC) and provenance. `.github/workflows/publish-mcp.yml` waits for the npm version, validates `server.json` and publishes the metadata to the official MCP Registry using GitHub OIDC. No `NPM_TOKEN` or Registry token is needed. Configure the npm trusted publisher on npmjs.com for `ordinarykai/ai-image-gen-mcp` and `publish.yml` with no environment name. Each version can only be published once.

## License

MIT License. See [LICENSE](LICENSE). Report issues at [GitHub Issues](https://github.com/ordinarykai/ai-image-gen-mcp/issues).
