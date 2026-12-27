// Saves idea files to a GitHub repository. Each save is one commit.

/** Accepts "owner/repo" or a pasted github.com link. */
export function parseRepo(input) {
  const path = input.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/\.git$|\/+$/g, "");
  const [owner, repo] = path.split("/");
  return owner && repo ? `${owner}/${repo}` : null;
}

export function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

export function fileName(title) {
  const slug = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/, "");
  return `${today()}-${slug || "idea"}`;
}

function explain(status, message) {
  if (status === 401) return "GitHub rejected the token. It may be wrong or expired.";
  if (status === 403) return "The token can't write to that repository. Give it Contents: Read and write.";
  if (status === 404) return "Repository not found. Check its name, and that the token has access to it.";
  return `GitHub error ${status}: ${message || "no details given"}`;
}

/** Creates ideas/<name>.md and returns its link. Never overwrites an existing file. */
export async function saveToGitHub({ repo, token, name, base64, title }) {
  for (let n = 1; n <= 20; n++) {
    const path = `ideas/${name}${n > 1 ? `-${n}` : ""}.md`;
    let res;
    try {
      res = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
        method: "PUT",
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: `Add idea: ${title}`, content: base64 }),
      });
    } catch {
      throw new Error("Couldn't reach GitHub. Check your internet and try again.");
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data.content.html_url;
    // GitHub asks for a "sha" when the file already exists, so try the next name.
    if (res.status === 422 && /sha/i.test(data.message || "")) continue;
    throw new Error(explain(res.status, data.message));
  }
  throw new Error("Too many ideas with that name today. Change the title and try again.");
}
