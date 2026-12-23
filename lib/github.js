// Starts the sync workflow on GitHub, when the site has a GitHub token (GITHUB_TOKEN, GITHUB_REPO)
export async function startSync(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return false;
  const res = await fetch(
    `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/sync.yml/dispatches`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
        "user-agent": "docsource",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({ ref: env.GITHUB_BRANCH || "main" }),
    },
  );
  return res.status === 204;
}
