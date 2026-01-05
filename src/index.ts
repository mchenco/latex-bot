import { getSandbox } from '@cloudflare/sandbox';

export { Sandbox } from '@cloudflare/sandbox';

// Configuration and limits
const COMPILATION_TIMEOUT_MS = 120000; // 2 minutes
const MAX_LOG_SIZE = 3000; // characters
const MAX_PDF_SIZE_MB = 10;

// GitHub webhook payload types
interface GitHubPullRequestEvent {
  action: 'opened' | 'reopened' | 'synchronize' | string;
  pull_request: {
    number: number;
    head: {
      ref: string;
      sha: string;
      repo: {
        clone_url: string;
        full_name: string;
      };
    };
    base: {
      repo: {
        clone_url: string;
        full_name: string;
      };
    };
  };
  repository: {
    full_name: string;
    clone_url: string;
  };
}

interface GitHubIssueCommentEvent {
  action: 'created' | string;
  issue: {
    number: number;
    pull_request?: {
      url: string;
    };
  };
  comment: {
    body: string;
    user: {
      login: string;
    };
  };
  repository: {
    full_name: string;
    clone_url: string;
  };
}

// Verify GitHub webhook signature
async function verifyGitHubSignature(
  payload: string,
  signature: string,
  secret: string
): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signed = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const expectedSignature = 'sha256=' + Array.from(new Uint8Array(signed))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  return signature === expectedSignature;
}

// Post a comment to a GitHub PR
async function postGitHubComment(
  repoFullName: string,
  prNumber: number,
  comment: string,
  env: Env
): Promise<number> {
  const [owner, repo] = repoFullName.split('/');
  const url = `https://api.github.com/repos/${owner}/${repo}/issues/${prNumber}/comments`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'latex-bot',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ body: comment })
  });

  const data = await response.json() as any;
  return data.id;
}

// Update an existing GitHub comment
async function updateGitHubComment(
  repoFullName: string,
  commentId: number,
  comment: string,
  env: Env
): Promise<void> {
  const [owner, repo] = repoFullName.split('/');
  const url = `https://api.github.com/repos/${owner}/${repo}/issues/comments/${commentId}`;

  await fetch(url, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'latex-bot',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ body: comment })
  });
}

// Get list of changed files in PR
async function getChangedFiles(
  repoFullName: string,
  prNumber: number,
  env: Env
): Promise<string[]> {
  const [owner, repo] = repoFullName.split('/');
  const url = `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}/files`;

  const response = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'latex-bot'
    }
  });

  const files = await response.json() as any[];
  return files.map(f => f.filename);
}

// Find .tex files in PR changes only (security: don't compile arbitrary repo files)
async function findTexFilesInPR(
  sandbox: any,
  repoPath: string,
  changedFiles: string[]
): Promise<string[]> {
  const texFilesInPR: string[] = [];

  // Only check .tex files that were changed in this PR
  const texFiles = changedFiles.filter(f => f.endsWith('.tex'));

  for (const file of texFiles) {
    const fullPath = `${repoPath}/${file}`;
    try {
      // Just check if file exists - no need to filter by \documentclass
      await sandbox.readFile(fullPath);
      texFilesInPR.push(fullPath);
    } catch (e) {
      // File might not exist or be readable, skip it
      continue;
    }
  }

  return texFilesInPR;
}

// Detect main document from list of candidates
function selectMainDocument(texFiles: string[], repoName: string): string | null {
  if (texFiles.length === 0) return null;
  if (texFiles.length === 1) return texFiles[0];

  // Prefer files with common main document names
  const preferredNames = ['main.tex', 'paper.tex', 'article.tex', `${repoName}.tex`];

  for (const preferred of preferredNames) {
    const match = texFiles.find(f => f.endsWith(preferred));
    if (match) return match;
  }

  // Return the first one
  return texFiles[0];
}

// Sanitize file path to prevent command injection
function sanitizePath(path: string): string {
  // Remove any characters that could be used for command injection
  return path.replace(/[;&|`$(){}[\]<>]/g, '');
}

// Sanitize git references (branch names, etc) to prevent command injection
function sanitizeGitRef(ref: string): string {
  // Only allow alphanumeric, hyphens, underscores, slashes, dots
  // This is safe for git branch names and prevents shell metacharacters
  return ref.replace(/[^a-zA-Z0-9\-_/.]/g, '');
}

// Sanitize package names for tlmgr
function sanitizePackageName(pkg: string): string {
  // Only allow alphanumeric, hyphens, dots (standard package naming)
  return pkg.replace(/[^a-zA-Z0-9\-.]/g, '');
}

// Compile LaTeX file to PDF
async function compileLatex(
  sandbox: any,
  texFile: string,
  repoPath: string
): Promise<{ success: boolean; pdfPath?: string; logs: string; error?: string }> {
  // Sanitize paths to prevent command injection
  texFile = sanitizePath(texFile);

  const fileName = texFile.split('/').pop()!;
  const fileDir = texFile.substring(0, texFile.lastIndexOf('/'));
  const baseName = fileName.replace('.tex', '');

  // Run pdflatex twice (for references)
  const result1 = await sandbox.exec(
    `cd ${fileDir} && pdflatex -interaction=nonstopmode -halt-on-error ${fileName}`
  );

  let logs = result1.stdout + '\n' + result1.stderr;

  // Check for missing packages
  const missingPackageMatch = result1.stderr.match(/LaTeX Error: File `([^']+)' not found/);
  if (missingPackageMatch) {
    const missingPackage = sanitizePackageName(missingPackageMatch[1].replace('.sty', ''));
    logs += `\n\n🔧 Attempting to install missing package: ${missingPackage}\n`;

    // Try to install the package
    const installResult = await sandbox.exec(`tlmgr install ${missingPackage}`);
    logs += installResult.stdout + '\n' + installResult.stderr;

    if (installResult.success) {
      // Retry compilation
      const retryResult = await sandbox.exec(
        `cd ${fileDir} && pdflatex -interaction=nonstopmode -halt-on-error ${fileName}`
      );
      logs += '\n\n🔄 Retry after package installation:\n';
      logs += retryResult.stdout + '\n' + retryResult.stderr;

      if (!retryResult.success) {
        return { success: false, logs, error: 'Compilation failed after installing missing package' };
      }
    } else {
      return { success: false, logs, error: `Failed to install package: ${missingPackage}` };
    }
  } else if (!result1.success) {
    return { success: false, logs, error: 'Compilation failed' };
  }

  // Run second pass for references
  const result2 = await sandbox.exec(
    `cd ${fileDir} && pdflatex -interaction=nonstopmode -halt-on-error ${fileName}`
  );
  logs += '\n\n=== Second pass ===\n' + result2.stdout + '\n' + result2.stderr;

  const pdfPath = `${fileDir}/${baseName}.pdf`;

  // Check if PDF was created
  const checkPdf = await sandbox.exec(`test -f ${pdfPath} && echo "exists"`);
  if (!checkPdf.stdout.includes('exists')) {
    return { success: false, logs, error: 'PDF file was not generated' };
  }

  return { success: true, pdfPath, logs };
}

// Commit PDF to PR branch
async function commitPdfToBranch(
  sandbox: any,
  repoPath: string,
  pdfPath: string,
  fileName: string,
  headRef: string
): Promise<string> {
  // Sanitize inputs
  const safeHeadRef = sanitizeGitRef(headRef);
  const safeFileName = sanitizePath(fileName);

  // Create output directory
  await sandbox.exec(`mkdir -p ${repoPath}/.latex-bot-output`);

  // Copy PDF to output directory
  const outputPath = `${repoPath}/.latex-bot-output/${safeFileName}`;
  await sandbox.exec(`cp ${pdfPath} ${outputPath}`);

  // Configure git
  await sandbox.exec(`cd ${repoPath} && git config user.name "latex-bot"`);
  await sandbox.exec(`cd ${repoPath} && git config user.email "latex-bot@users.noreply.github.com"`);

  // Fetch latest changes to avoid push conflicts
  await sandbox.exec(`cd ${repoPath} && git fetch origin ${safeHeadRef}`);
  await sandbox.exec(`cd ${repoPath} && git rebase origin/${safeHeadRef}`);

  // Add and commit
  await sandbox.exec(`cd ${repoPath} && git add .latex-bot-output/${safeFileName}`);
  await sandbox.exec(`cd ${repoPath} && git commit -m "Add compiled PDF: ${safeFileName}"`);

  // Push to remote (credentials already configured globally)
  const pushResult = await sandbox.exec(`cd ${repoPath} && git push origin HEAD:${safeHeadRef}`);

  if (!pushResult.success) {
    throw new Error(`Failed to push PDF: ${pushResult.stderr}`);
  }

  // Return the blob URL (need to get the commit SHA)
  const shaResult = await sandbox.exec(`cd ${repoPath} && git rev-parse HEAD`);
  const commitSha = shaResult.stdout.trim();

  return commitSha;
}

// Handle LaTeX compilation for a PR
async function handleLatexCompilation(
  event: GitHubPullRequestEvent | GitHubIssueCommentEvent,
  env: Env,
  ctx: ExecutionContext,
  targetFile?: string
): Promise<void> {
  const isPREvent = 'pull_request' in event;
  const repoFullName = event.repository.full_name;
  const prNumber = isPREvent ? event.pull_request.number : event.issue.number;

  // Get PR details if this is a comment event
  let cloneUrl: string;
  let headRef: string;
  let headSha: string;

  if (isPREvent) {
    cloneUrl = event.pull_request.head.repo.clone_url;
    headRef = event.pull_request.head.ref;
    headSha = event.pull_request.head.sha;
  } else {
    // For comment events, we need to fetch PR details
    const [owner, repo] = repoFullName.split('/');
    const prUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}`;
    const prResponse = await fetch(prUrl, {
      headers: {
        'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'latex-bot'
      }
    });
    const prData = await prResponse.json() as any;
    cloneUrl = prData.head.repo.clone_url;
    headRef = prData.head.ref;
    headSha = prData.head.sha;
  }

  // Sanitize git inputs to prevent command injection
  const safeHeadRef = sanitizeGitRef(headRef);

  const isManualTrigger = !isPREvent; // Manual trigger is when it's NOT a PR event (it's a comment)

  // Create authenticated clone URL
  // Note: Token will appear in sandbox logs (visible via wrangler tail to bot owner only)
  const cloneUrlWithToken = cloneUrl.replace('https://github.com/', `https://x-access-token:${env.GITHUB_TOKEN}@github.com/`);

  // Process asynchronously
  ctx.waitUntil((async () => {
    let commentId: number | null = null;
    try {
      // Get or create sandbox (one per repo, not per PR)
      const sandboxId = `latex-${repoFullName.replace('/', '-')}`;
      const sandbox = getSandbox(env.Sandbox, sandboxId);

      // Clone or update repository
      const repoPath = '/workspace/repo';

      // Check if repo exists
      const checkRepo = await sandbox.exec(`test -d ${repoPath} && echo "exists"`);

      if (checkRepo.stdout.includes('exists')) {
        // Repo exists, fetch and reset to latest
        // Configure git credentials for fetch/push operations
        await sandbox.exec(`git config --global credential.helper store`);
        await sandbox.writeFile('/.git-credentials', `https://x-access-token:${env.GITHUB_TOKEN}@github.com`);

        await sandbox.exec(`cd ${repoPath} && git fetch origin ${safeHeadRef}`);
        await sandbox.exec(`cd ${repoPath} && git reset --hard origin/${safeHeadRef}`);
      } else {
        // Clone fresh with token in URL
        const cloneResult = await sandbox.exec(`git clone --depth 1 --branch ${safeHeadRef} ${cloneUrlWithToken} ${repoPath}`);

        if (!cloneResult.success) {
          // Sanitize error message to remove token before showing to user
          const sanitizedError = cloneResult.stderr.replace(new RegExp(env.GITHUB_TOKEN, 'g'), '***');
          // Post error comment
          await postGitHubComment(
            repoFullName,
            prNumber,
            `❌ Failed to clone repository\n\nError: ${sanitizedError}\n\nPlease check:\n- GitHub token has access to this repository\n- Branch name is correct: \`${headRef}\``,
            env
          );
          return;
        }

        // Configure git credentials for future push operations
        await sandbox.exec(`git config --global credential.helper store`);
        await sandbox.writeFile('/.git-credentials', `https://x-access-token:${env.GITHUB_TOKEN}@github.com`);
      }

      // Check if the latest commit was made by the bot (prevent infinite loop)
      // Only skip for automatic triggers; manual commands should always compile
      if (!isManualTrigger) {
        const authorCheck = await sandbox.exec(`cd ${repoPath} && git log -1 --format='%an'`);
        const authorName = authorCheck.stdout.trim();

        if (authorName === 'latex-bot') {
          // Silently skip - don't post any comment
          return;
        }
      }

      // Get list of changed files in this PR (security: only compile files in PR)
      const changedFiles = await getChangedFiles(repoFullName, prNumber, env);
      const texFilesChanged = changedFiles.filter(f => f.endsWith('.tex'));

      // For automatic triggers, silently skip if no .tex files in PR
      if (!isManualTrigger && !targetFile && texFilesChanged.length === 0) {
        // No .tex files in this PR, nothing to compile
        return;
      }

      // Only post initial comment if we're actually going to compile
      commentId = await postGitHubComment(
        repoFullName,
        prNumber,
        '🔄 LaTeX compilation started...',
        env
      );

      // Select which file to compile
      let fileToCompile: string | null = null;

      if (targetFile) {
        // User specified a file - check if it's in PR changes (security)
        const sanitizedTarget = sanitizePath(targetFile);

        // Check if the specified file is in the PR changes
        const isInPR = changedFiles.some(f =>
          f === sanitizedTarget || f.endsWith(sanitizedTarget) || sanitizedTarget.endsWith(f)
        );

        if (!isInPR) {
          await updateGitHubComment(
            repoFullName,
            commentId,
            `❌ File \`${targetFile}\` is not in this PR's changes.\n\nFor security, only files changed in this PR can be compiled.\n\nChanged .tex files in this PR:\n${changedFiles.filter(f => f.endsWith('.tex')).map(f => `- ${f}`).join('\n') || '(none)'}`,
            env
          );
          return;
        }

        // File is in PR, compile it
        fileToCompile = `${repoPath}/${sanitizedTarget}`;

        // Verify file exists
        try {
          await sandbox.readFile(fileToCompile);
        } catch (e) {
          await updateGitHubComment(
            repoFullName,
            commentId,
            `❌ File \`${targetFile}\` not found in repository`,
            env
          );
          return;
        }
      } else {
        // Auto-detect: find .tex files in PR changes
        const texFiles = await findTexFilesInPR(sandbox, repoPath, changedFiles);

        if (texFiles.length === 0) {
          const debugMsg = texFilesChanged.length > 0
            ? `⚠️ No .tex files found in PR changes\n\nChanged .tex files detected: ${texFilesChanged.join(', ')}\nBut could not read them from the repository.`
            : `⚠️ No .tex files found in PR changes\n\nAll changed files:\n${changedFiles.slice(0, 10).map(f => `- ${f}`).join('\n')}${changedFiles.length > 10 ? `\n... and ${changedFiles.length - 10} more` : ''}`;

          await updateGitHubComment(
            repoFullName,
            commentId,
            debugMsg,
            env
          );
          return;
        }

        // Auto-detect main document
        const repoName = repoFullName.split('/')[1];
        fileToCompile = selectMainDocument(texFiles, repoName);
      }

      if (!fileToCompile) {
        await updateGitHubComment(
          repoFullName,
          commentId,
          '❌ Could not determine which .tex file to compile',
          env
        );
        return;
      }

      const fileName = fileToCompile.split('/').pop()!;
      await updateGitHubComment(
        repoFullName,
        commentId,
        `🔨 Compiling ${fileName}...`,
        env
      );

      // Compile LaTeX
      const compileResult = await compileLatex(sandbox, fileToCompile, repoPath);

      if (!compileResult.success) {
        // Update comment with error and logs
        const errorMsg = `❌ Compilation failed: ${compileResult.error}\n\n<details>\n<summary>View compilation logs</summary>\n\n\`\`\`\n${compileResult.logs.slice(-MAX_LOG_SIZE)}\n\`\`\`\n</details>`;
        await updateGitHubComment(
          repoFullName,
          commentId,
          errorMsg,
          env
        );
        return;
      }

      // Commit PDF to branch
      const pdfFileName = fileName.replace('.tex', '.pdf');
      const commitSha = await commitPdfToBranch(
        sandbox,
        repoPath,
        compileResult.pdfPath!,
        pdfFileName,
        safeHeadRef
      );

      // Generate download link
      const [owner, repo] = repoFullName.split('/');
      const blobUrl = `https://github.com/${owner}/${repo}/blob/${commitSha}/.latex-bot-output/${pdfFileName}`;
      const rawUrl = `https://github.com/${owner}/${repo}/raw/${commitSha}/.latex-bot-output/${pdfFileName}`;

      // Update comment with success
      const successMsg = `✅ Compiled successfully!

**File:** ${fileName}
**Output:** [Download PDF](${rawUrl}) | [View on GitHub](${blobUrl})

<details>
<summary>View compilation logs</summary>

\`\`\`
${compileResult.logs.slice(-MAX_LOG_SIZE)}
\`\`\`
</details>`;

      await updateGitHubComment(
        repoFullName,
        commentId,
        successMsg,
        env
      );

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      const stackTrace = error instanceof Error ? error.stack : '';

      // Only update comment if we posted one
      if (commentId) {
        await updateGitHubComment(
          repoFullName,
          commentId,
          `❌ Compilation failed: ${errorMessage}\n\n<details>\n<summary>Stack trace</summary>\n\n\`\`\`\n${stackTrace}\n\`\`\`\n</details>`,
          env
        );
      } else {
        // No comment to update, post a new one
        await postGitHubComment(
          repoFullName,
          prNumber,
          `❌ Compilation failed: ${errorMessage}\n\n<details>\n<summary>Stack trace</summary>\n\n\`\`\`\n${stackTrace}\n\`\`\`\n</details>`,
          env
        );
      }
    }
  })());
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // GitHub webhook endpoint
    if (url.pathname === '/webhook' && request.method === 'POST') {
      // Verify signature
      const signature = request.headers.get('x-hub-signature-256');
      const payload = await request.text();

      if (!signature || !env.GITHUB_WEBHOOK_SECRET) {
        return new Response('Unauthorized', { status: 401 });
      }

      const isValid = await verifyGitHubSignature(payload, signature, env.GITHUB_WEBHOOK_SECRET);
      if (!isValid) {
        return new Response('Invalid signature', { status: 401 });
      }

      // Parse event
      const event = JSON.parse(payload);
      const eventType = request.headers.get('x-github-event');

      // Handle pull_request events
      if (eventType === 'pull_request') {
        const prEvent = event as GitHubPullRequestEvent;
        if (['opened', 'reopened', 'synchronize'].includes(prEvent.action)) {
          await handleLatexCompilation(prEvent, env, ctx);
        }
      }

      // Handle issue_comment events (for /latex commands or @latex-bot mentions)
      if (eventType === 'issue_comment') {
        const commentEvent = event as GitHubIssueCommentEvent;
        if (commentEvent.action === 'created' && commentEvent.issue.pull_request) {
          const body = commentEvent.comment.body.trim();

          // Check for /latex command or @latex-bot mention
          const isLatexCommand = body.startsWith('/latex');
          const isBotMention = body.includes('@latex-bot');

          if (isLatexCommand || isBotMention) {
            const parts = body.split(/\s+/);

            // Find the command and target file
            let command: string | undefined;
            let targetFile: string | undefined;

            if (isLatexCommand) {
              command = parts[1]; // 'compile'
              targetFile = parts[2]; // optional file path
            } else if (isBotMention) {
              // For @latex-bot, look for 'compile' after the mention
              const mentionIndex = parts.findIndex(p => p.includes('@latex-bot'));
              if (mentionIndex >= 0 && parts[mentionIndex + 1]) {
                command = parts[mentionIndex + 1]; // 'compile'
                targetFile = parts[mentionIndex + 2]; // optional file path
              }
            }

            if (command === 'compile') {
              await handleLatexCompilation(commentEvent, env, ctx, targetFile);
            }
          }
        }
      }

      return new Response('OK', { status: 200 });
    }

    // Health check endpoint
    if (url.pathname === '/health') {
      return Response.json({ status: 'ok' });
    }

    return new Response('LaTeX Bot - Send webhooks to /webhook', { status: 200 });
  }
};
