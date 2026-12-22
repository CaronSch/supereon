import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

export interface Result {
  /** null when a signal ended the process. */
  code: number | null;
  timedOut: boolean;
  stdout: string;
  /** stdout and stderr, interleaved. */
  output: string;
}

export interface Options {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs?: number;
  /** Append all output to this file. */
  log?: string;
  onLine?: (line: string) => void;
}

const KILL_GRACE_MS = 10_000;
const active = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // The whole group is already gone.
  }
}

/** Runs a command in its own process group, so that a timeout also ends everything it started. */
export function exec(command: string, args: string[], options: Options): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, detached: true });
    const log = options.log ? createWriteStream(options.log, { flags: "a" }) : null;
    let stdout = "";
    let output = "";
    let partialLine = "";
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const pid = child.pid;
    if (pid !== undefined) active.add(pid);

    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          signalGroup(pid!, "SIGTERM");
          killTimer = setTimeout(() => signalGroup(pid!, "SIGKILL"), KILL_GRACE_MS);
        }, options.timeoutMs)
      : undefined;

    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      stdout += text;
      output += text;
      log?.write(text);
      if (options.onLine) {
        const lines = (partialLine + text).split("\n");
        partialLine = lines.pop()!;
        lines.forEach(options.onLine);
      }
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      log?.write(text);
    });

    // A command that exits without reading its input is not an error here; its exit code tells.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);

    child.on("error", (error) => {
      clearTimeout(timer);
      log?.end();
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      // Background processes left behind would hold the pipes open and keep running.
      signalGroup(pid!, "SIGKILL");
      active.delete(pid!);
      const finish = () => {
        clearTimeout(closeTimer);
        child.stdout.destroy();
        child.stderr.destroy();
        log?.end();
        resolve({ code, timedOut, stdout, output });
      };
      // A process that moved to another group can still hold the pipes.
      const closeTimer = setTimeout(finish, 2000);
      child.once("close", finish);
    });
  });
}

/** Ends every command that is still running; for use when the parent itself is told to stop. */
export function killActive(): void {
  for (const pid of active) signalGroup(pid, "SIGTERM");
}

/** Like `exec`, but a failure throws with the end of the output. Returns stdout. */
export async function must(command: string, args: string[], options: Options): Promise<string> {
  const result = await exec(command, args, options);
  if (result.code !== 0) {
    const why = result.timedOut ? "timed out" : `exited with ${result.code}`;
    throw new Error(`\`${[command, ...args].join(" ")}\` ${why}\n${tail(result.output)}`);
  }
  return result.stdout;
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await must("git", args, { cwd })).trimEnd();
}

export function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

export function tail(text: string, count = 60): string {
  return lines(text).slice(-count).join("\n");
}
