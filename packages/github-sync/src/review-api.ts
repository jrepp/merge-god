export interface ReviewPullRequest {
  head_sha: string;
  author_login: string;
  state: string;
  url: string;
  labels: string[];
}
export interface ReviewFile { path: string; patch: string | null }
export interface PublishedReview { id: number; url: string; body: string; state: string; author_login: string; submitted_at?: string | null }
export interface ReviewComment { id: number; body: string; author_login: string; url: string }
export interface InlineReviewComment { path: string; line: number; side: "LEFT" | "RIGHT"; body: string }
export interface PullRequestReviewApi {
  getPullRequest(number: number): Promise<ReviewPullRequest>;
  getViewer(): Promise<string>;
  getFiles(number: number): Promise<ReviewFile[]>;
  getReviews(number: number): Promise<PublishedReview[]>;
  getComments(number: number): Promise<ReviewComment[]>;
  createReview(number: number, input: { commit_id: string; event: "APPROVE" | "COMMENT" | "REQUEST_CHANGES"; body: string; comments: InlineReviewComment[] }): Promise<PublishedReview>;
  writeComment(number: number, body: string, existingId: number | null): Promise<ReviewComment>;
  parkChangesRequested(number: number): Promise<void>;
}

type Request = (method: "GET" | "POST" | "PATCH", route: string, body?: Record<string, unknown>) => Promise<unknown>;
function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" ? value as Record<string, unknown> : {}; }

export function createPullRequestReviewApi(owner: string, repo: string, request: Request): PullRequestReviewApi {
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  async function pages(route: string): Promise<Record<string, unknown>[]> {
    const result: Record<string, unknown>[] = [];
    for (let page = 1; page <= 100; page++) {
      const data = await request("GET", `${route}?per_page=100&page=${page}`);
      if (!Array.isArray(data)) throw new Error("Expected a paginated GitHub collection");
      result.push(...data.map(record));
      if (data.length < 100) return result;
    }
    throw new Error("Review collection exceeded the bounded pagination limit");
  }
  function review(value: unknown): PublishedReview {
    const row = record(value);
    return { id: Number(row.id), url: String(row.html_url ?? ""), body: String(row.body ?? ""), state: String(row.state ?? ""), author_login: String(record(row.user).login ?? ""), submitted_at: typeof row.submitted_at === "string" ? row.submitted_at : null };
  }
  function comment(value: unknown): ReviewComment {
    const row = record(value);
    return { id: Number(row.id), url: String(row.html_url ?? ""), body: String(row.body ?? ""), author_login: String(record(row.user).login ?? "") };
  }
  return {
    async getPullRequest(number) {
      const row = record(await request("GET", `${base}/pulls/${number}`));
      if (!Array.isArray(row.labels)) throw new Error("PR labels are unavailable; review park state cannot be verified");
      return { head_sha: String(record(row.head).sha ?? ""), author_login: String(record(row.user).login ?? ""), state: String(row.state ?? ""), url: String(row.html_url ?? ""),
        labels: row.labels.map((label) => typeof label === "string" ? label : String(record(label).name ?? "")).filter(Boolean) };
    },
    async getViewer() { return String(record(await request("GET", "/user")).login ?? ""); },
    async getFiles(number) { return (await pages(`${base}/pulls/${number}/files`)).map((row) => ({ path: String(row.filename), patch: typeof row.patch === "string" ? row.patch : null })); },
    async getReviews(number) { return (await pages(`${base}/pulls/${number}/reviews`)).map(review); },
    async getComments(number) { return (await pages(`${base}/issues/${number}/comments`)).map(comment); },
    async createReview(number, input) { return review(await request("POST", `${base}/pulls/${number}/reviews`, input)); },
    async writeComment(number, body, existingId) {
      return comment(await request(existingId === null ? "POST" : "PATCH", existingId === null ? `${base}/issues/${number}/comments` : `${base}/issues/comments/${existingId}`, { body }));
    },
    async parkChangesRequested(number) {
      const name = "merge:changes-requested";
      try { await request("POST", `${base}/labels`, { name, color: "C2410C", description: "Published blocking review findings; parked pending changes and re-review" }); }
      catch (error) {
        if ((error as { status?: number }).status !== 422) throw error;
        await request("GET", `${base}/labels/${encodeURIComponent(name)}`);
      }
      await request("POST", `${base}/issues/${number}/labels`, { labels: [name] });
    },
  };
}
