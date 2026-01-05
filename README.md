# LaTeX Bot

A GitHub bot built with Cloudflare Sandbox SDK that automatically compiles LaTeX files in pull requests and commits the generated PDFs back to the branch.

**[→ See it in action!](https://github.com/mchenco/latex-bot/pull/5)** Check out the example PR to see how the bot works.

## Features

- **Automatic Compilation**: Triggers on PR open, reopen, or new commits (skips if last commit is from bot)
- **Manual Trigger**: Use `/latex compile` or `@latex-bot compile` commands to force compilation
- **Smart Detection**: Automatically finds and compiles .tex files changed in the PR
- **Package Auto-Install**: Detects missing LaTeX packages and installs them via tlmgr
- **PDF Delivery**: Commits compiled PDFs to `.latex-bot-output/` in the PR branch
- **Detailed Feedback**: Posts compilation status, logs, and download links in PR comments
- **Secure**: Only compiles files in PR changes, validates webhook signatures

## How It Works

**Architecture:**
- **Cloudflare Workers**: Handles webhooks and orchestration
- **Sandbox SDK**: Isolated Docker container with LaTeX toolchain
- **Durable Objects**: Maintains per-repository sandbox state
- **GitHub API**: Retrieves PR files, posts comments, commits PDFs

**Compilation Flow:**
1. GitHub sends a webhook when a PR is opened/updated or `/latex compile` is commented
2. Worker validates the webhook signature and checks for `.tex` file changes
3. If `.tex` files found (or manual trigger), spawns a sandbox
4. Sandbox clones the PR branch and identifies changed `.tex` files
5. Compiles with pdflatex (runs twice for cross-references)
6. Auto-installs missing packages via tlmgr if needed
7. Commits generated PDF to `.latex-bot-output/` in the PR branch
8. Posts/updates a comment with compilation status and download links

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
- A PR is opened with `.tex` file changes
- A PR is reopened with `.tex` file changes
- New commits with `.tex` changes are pushed to a PR

**Note:** The bot silently skips if:
- No `.tex` files are changed in the PR
- The last commit was made by the bot itself (prevents infinite loops)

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
