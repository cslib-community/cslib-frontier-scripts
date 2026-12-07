// The GitHub client: where the token comes from, how the client is built and how a failure
// is reported. This is the only file that imports `octokit` or runs `gh`.

import { execFile } from "node:child_process";
import { dirname } from "node:path";
import { promisify } from "node:util";
import type { Octokit } from "octokit";

export type GitHub = Octokit;

/** A failure with a message meant for the user. It is printed without a stack. */
export class Failure extends Error {}

const run = promisify(execFile);

/**
 * The token: `GH_TOKEN`, else `GITHUB_TOKEN`, else what `gh auth token` prints. An empty
 * value counts as absent, and so does any failure of `gh` (not installed, signed out).
 * The token is read, never stored.
 */
async function resolveToken(): Promise<string> {
  const fromEnvironment = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (fromEnvironment) return fromEnvironment;
  try {
    const token = (await run("gh", ["auth", "token"])).stdout.trim();
    if (token) return token;
  } catch {
    // Fall through: no token from `gh`.
  }
  throw new Failure(
    "No GitHub token: set GH_TOKEN or GITHUB_TOKEN, or sign in with `gh auth login`.",
  );
}

/**
 * Build the client. `octokit` is imported here, not at the top of the file, so that a script
 * can print its help without the dependencies installed.
 */
export async function createGitHub(): Promise<GitHub> {
  const auth = await resolveToken();
  let sdk: typeof import("octokit");
  try {
    sdk = await import("octokit");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_MODULE_NOT_FOUND") {
      const root = dirname(import.meta.dirname);
      throw new Failure(`octokit is not installed: run \`npm ci\` in ${root} first.`);
    }
    throw error;
  }
  // Retries stay at Octokit's default, which covers a 502. Throttling is off: the plugin
  // sends GraphQL requests one at a time and a second apart, which makes a run over every
  // open pull request several times slower. Without it a rate-limit answer is not waited
  // out and is reported as a failure. Warnings go to standard error, because standard
  // output carries only results.
  return new sdk.Octokit({
    auth,
    throttle: { enabled: false },
    log: {
      debug: () => {},
      info: () => {},
      warn: (message: string) => console.error(message),
      error: (message: string) => console.error(message),
    },
  });
}

/** The login of the account the token belongs to. */
export async function fetchLogin(github: GitHub): Promise<string> {
  try {
    return (await github.rest.users.getAuthenticated()).data.login;
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") {
      throw new Failure(
        `Cannot determine your login (GitHub answered ${status}): pass --me LOGIN.`,
      );
    }
    throw error;
  }
}

type Headers = Record<string, unknown> | undefined;

/** ` (request <id>)` for the request ID in `headers`, or nothing when there is none. */
function requestNote(headers: Headers): string {
  const id = headers?.["x-github-request-id"];
  return typeof id === "string" && id ? ` (request ${id})` : "";
}

/**
 * Print one line about a failure to standard error and exit with status 2. Errors are
 * recognized by their shape, so that no class from `@octokit/*` is needed. Anything that is
 * not recognized is a bug and is printed in full.
 */
export function exitWithFailure(error: unknown): never {
  const e = (typeof error === "object" && error !== null ? error : {}) as {
    message?: unknown;
    errors?: unknown;
    status?: unknown;
    headers?: Headers;
    response?: { headers?: Headers };
  };
  if (error instanceof Failure) {
    console.error(error.message);
  } else if (Array.isArray(e.errors)) {
    const messages = e.errors.map((x: { message?: unknown }) => String(x?.message ?? x));
    console.error(`GitHub GraphQL error: ${messages.join("; ")}${requestNote(e.headers)}`);
  } else if (typeof e.status === "number") {
    console.error(
      `GitHub request failed: ${e.status} ${String(e.message)}${requestNote(e.response?.headers)}`,
    );
  } else {
    console.error(error);
  }
  process.exit(2);
}
