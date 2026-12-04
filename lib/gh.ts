// Thin wrapper around the `gh` CLI. Authentication is whatever `gh auth` already holds,
// so no token handling is needed here.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Run `gh` with the given arguments and return its standard output. */
export async function gh(args: string[]): Promise<string> {
  const { stdout } = await run("gh", args, { maxBuffer: 512 * 1024 * 1024 });
  return stdout;
}

/** Run `gh` and parse its standard output as JSON. */
export async function ghJson<T>(args: string[]): Promise<T> {
  return JSON.parse(await gh(args)) as T;
}

/** The login of the account `gh` is authenticated as. */
export async function currentLogin(): Promise<string> {
  return (await gh(["api", "user", "--jq", ".login"])).trim();
}
