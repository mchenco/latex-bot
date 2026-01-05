# LaTeX Bot

A GitHub bot built with Cloudflare Sandbox SDK that automatically compiles LaTeX files in pull requests and commits the generated PDFs back to the branch.

## Features

- **Automatic Compilation**: Triggers on PR open, reopen, or new commits (skips if last commit is from bot)
- **Manual Trigger**: Use `/latex compile` or `@latex-bot compile` commands to force compilation
- **Smart Detection**: Automatically finds and compiles .tex files changed in the PR
- **Package Auto-Install**: Detects missing LaTeX packages and installs them via tlmgr
- **PDF Delivery**: Commits compiled PDFs to `.latex-bot-output/` in the PR branch
- **Detailed Feedback**: Posts compilation status, logs, and download links in PR comments
- **Secure**: Only compiles files in PR changes, validates webhook signatures

## How It Works

1. GitHub sends a webhook when a PR is opened or `/latex compile` is commented
2. Cloudflare Worker validates the webhook and spawns a sandbox
3. Sandbox clones the repository and finds .tex files
4. Compiles the main document with pdflatex (runs twice for references)
5. If packages are missing, attempts to install them with tlmgr
6. Commits the generated PDF to `.latex-bot-output/` in the PR branch
7. Posts a comment with download links and compilation logs

## Setup

### Prerequisites

- Cloudflare Workers Paid plan (Containers require paid plan)
- GitHub repository with LaTeX files
- GitHub Personal Access Token

### 1. Clone and Install

```bash
git clone <your-fork>
cd latex-bot
npm install
```

### 2. Configure GitHub Access

Create a GitHub Personal Access Token:

**For Fine-Grained Tokens:**
- Repository access: Select repositories
- Permissions:
  - Contents: Read and write
  - Pull requests: Read and write
  - Metadata: Read-only

**For Classic Tokens:**
- Select scope: `repo` (Full control of private repositories)

### 3. Set Secrets

```bash
# Set your GitHub token
npx wrangler secret put GITHUB_TOKEN

# Generate a random webhook secret
openssl rand -hex 32

# Set the webhook secret (use the output from above)
npx wrangler secret put GITHUB_WEBHOOK_SECRET
```

### 4. Deploy

```bash
npx wrangler deploy
```

The first deployment will build the Docker image with LaTeX (~2-3 minutes). Note your Worker URL from the output.

### 5. Configure GitHub Webhook

In your GitHub repository:

1. Go to **Settings → Webhooks → Add webhook**
2. **Payload URL**: `https://your-worker.workers.dev/webhook`
3. **Content type**: `application/json`
4. **Secret**: The same secret you set with `wrangler secret put GITHUB_WEBHOOK_SECRET`
5. **Events**: Select:
   - Pull requests
   - Issue comments
6. Click **Add webhook**

## Usage

### Automatic Compilation

The bot automatically compiles LaTeX when:
- A PR is opened
- A PR is reopened
- New commits are pushed to a PR (unless the last commit was made by the bot itself)

**Note:** The bot won't retrigger after committing a PDF to prevent infinite loops.

### Manual Compilation

Comment on any PR with either:

**Slash command:**
```
/latex compile
```

**Mention the bot:**
```
@latex-bot compile
```

To compile a specific file:
```
/latex compile path/to/file.tex
```
or
```
@latex-bot compile path/to/file.tex
```

### Output

Compiled PDFs are committed to `.latex-bot-output/` in your PR branch. The bot posts a comment with:
- Compilation status
- Download link (raw GitHub URL)
- View link (GitHub blob URL)
- Compilation logs (collapsed in details)

Example comment:

> ✅ Compiled successfully!
>
> **File:** main.tex
> **Output:** [Download PDF](https://github.com/user/repo/raw/abc123/.latex-bot-output/main.pdf) | [View on GitHub](https://github.com/user/repo/blob/abc123/.latex-bot-output/main.pdf)
>
> <details>
> <summary>View compilation logs</summary>
> ...
> </details>

## File Detection

The bot compiles any `.tex` file that was changed in the PR. If multiple `.tex` files are found, it automatically selects one based on preference:
1. `main.tex`
2. `paper.tex`
3. `article.tex`
4. `<repo-name>.tex`
5. First found

You can also specify which file to compile using `/latex compile path/to/file.tex`.

## Local Development

```bash
npx wrangler dev
```

Test the webhook locally:

```bash
curl -X POST http://localhost:8787/webhook \
  -H "x-github-event: pull_request" \
  -H "x-hub-signature-256: sha256=..." \
  -d @test-payload.json
```

For local testing, you can use [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/):

```bash
cloudflared tunnel --url http://localhost:8787
```

## Architecture

- **Cloudflare Workers**: Handles webhooks and orchestration
- **Sandbox SDK**: Isolated Docker container for git + LaTeX compilation
- **Durable Objects**: Maintains sandbox state
- **GitHub API**: Posts comments and commits PDFs

## Security

- **Token Visibility**: The GitHub token appears in internal sandbox logs (visible via `wrangler tail` to bot owner only). This is necessary for git authentication and doesn't expose the token to end users.
- **PR Scope**: The bot only compiles `.tex` files that were changed in the PR, preventing arbitrary file compilation.
- **Webhook Validation**: All GitHub webhooks are validated using HMAC-SHA256 signatures.

## Troubleshooting

### "No .tex files found"

Ensure your PR includes changes to `.tex` files. The bot only compiles files that are part of the PR changes.

### "Missing package" errors

The bot attempts to auto-install packages with `tlmgr`, but some packages may require dependencies not in the base image. Consider:
- Adding commonly-needed packages to the Dockerfile
- Using `\usepackage` for standard packages included in `texlive-latex-extra`

### Compilation timeout

LaTeX compilation can be slow for large documents. The sandbox has execution limits. Consider:
- Simplifying complex documents
- Removing unnecessary packages
- Using `pdflatex` options like `-draftmode` for faster builds

## Contributing

This is an open-source bot. Users deploy their own instances with their own Cloudflare accounts. No shared infrastructure needed!

## License

MIT
