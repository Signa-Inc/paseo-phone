// Команды самому Paseo. Текст задачи передаётся отдельным аргументом, без командной строки.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { readConfig } from "./config";

const execFileAsync = promisify(execFile);

export type Cli = (args: string[]) => Promise<any>;

export const paseoCli: Cli = async (args) => {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1", PASEO_NODE_ENV: "production" };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_WORKSPACE_ID;
  const APP = readConfig().paseoDir;
  const RESOURCES = join(APP, "resources");
  const { stdout } = await execFileAsync(
    join(APP, "Paseo.exe"),
    [
      "--disable-warning=DEP0040",
      join(RESOURCES, "app.asar.unpacked", "dist", "daemon", "node-entrypoint-runner.js"),
      "node-script",
      join(RESOURCES, "app.asar", "node_modules", "@getpaseo", "cli", "dist", "index.js"),
      ...args,
    ],
    { env, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 },
  );
  const start = stdout.search(/^[\[{]/m);
  return start === -1 ? stdout : JSON.parse(stdout.slice(start));
};

// Всё, что агент написал после твоего последнего сообщения.
export function lastReply(items: { type: string; text?: string }[]) {
  const from = items.map((item) => item.type).lastIndexOf("user_message");
  return items
    .slice(from + 1)
    .filter((item) => item.type === "assistant_message")
    .map((item) => item.text ?? "")
    .join("\n\n")
    .trim();
}
