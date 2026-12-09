// A tiny GitHub client over global fetch. No dependencies.

export type GithubClient = {
  rest<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
  // Every item of a paginated list endpoint (`per_page=100`, follows `rel="next"`).
  paginate<T = unknown>(path: string): Promise<T[]>;
  graphql<T = unknown>(query: string, variables: Record<string, unknown>): Promise<T>;
};

export class GithubError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function nextLink(header: string | null): string | undefined {
  if (header === null) return undefined;
  for (const part of header.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

export function createClient(options: {
  token: string;
  apiUrl?: string;
  fetchFn?: typeof fetch;
}): GithubClient {
  const apiUrl = (options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const doFetch = options.fetchFn ?? fetch;

  async function call(method: string, url: string, body?: unknown): Promise<Response> {
    // The token only ever goes to the API host, even if a Link header points elsewhere.
    if (!url.startsWith(`${apiUrl}/`)) throw new Error(`refusing to call ${url}`);
    const response = await doFetch(url, {
      method,
      headers: {
        authorization: `Bearer ${options.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "sobeck",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const text = (await response.text()).slice(0, 500);
      throw new GithubError(`${method} ${url} failed: ${response.status} ${text}`, response.status);
    }
    return response;
  }

  return {
    async rest<T>(method: string, path: string, body?: unknown): Promise<T> {
      const response = await call(method, `${apiUrl}${path}`, body);
      const text = await response.text();
      return (text === "" ? undefined : JSON.parse(text)) as T;
    },
    async paginate<T>(path: string): Promise<T[]> {
      const items: T[] = [];
      const sep = path.includes("?") ? "&" : "?";
      let url: string | undefined = `${apiUrl}${path}${sep}per_page=100`;
      while (url !== undefined) {
        const response = await call("GET", url);
        const page: unknown = await response.json();
        if (!Array.isArray(page)) throw new Error(`GET ${url} did not return a list`);
        items.push(...(page as T[]));
        url = nextLink(response.headers.get("link"));
      }
      return items;
    },
    async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
      // GitHub Enterprise serves GraphQL at <api>/graphql too.
      const response = await call("POST", `${apiUrl}/graphql`, { query, variables });
      const result = (await response.json()) as { data?: T; errors?: { message: string }[] };
      if (result.errors && result.errors.length > 0) {
        throw new Error(`graphql: ${result.errors.map((e) => e.message).join("; ")}`);
      }
      return result.data as T;
    },
  };
}
