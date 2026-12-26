// Чаты приложения Claude на этом компьютере: только неархивные, только чтение.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type DesktopChat = { id: string; title: string; project: string; active: number };
export type Line = { who: "ты" | "Claude"; text: string };

const TAIL_BYTES = 3 * 1024 * 1024;

export function sessionRoots() {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  const roaming = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
  const roots = [join(roaming, "Claude", "claude-code-sessions")];
  try {
    for (const name of readdirSync(join(local, "Claude-Data"))) {
      roots.push(join(local, "Claude-Data", name, "claude-code-sessions"));
    }
  } catch {
    return roots;
  }
  return roots;
}

export function listDesktopChats(roots = sessionRoots(), limit = 20) {
  const chats = new Map<string, DesktopChat>();
  for (const root of roots) {
    let files: string[] = [];
    try {
      files = readdirSync(root, { recursive: true, encoding: "utf8" });
    } catch {
      continue;
    }
    for (const file of files) {
      if (!/local_[^\\/]*\.json$/.test(file)) continue;
      try {
        const session = JSON.parse(readFileSync(join(root, file), "utf8"));
        if (session.isArchived || !session.cliSessionId) continue;
        chats.set(session.cliSessionId, {
          id: session.cliSessionId,
          title: session.title || "чат без названия",
          project: session.cwd ?? "",
          active: session.lastActivityAt ?? 0,
        });
      } catch {
        continue;
      }
    }
  }
  return [...chats.values()].sort((a, b) => b.active - a.active).slice(0, limit);
}

export function projectName(path: string) {
  const name = basename(path.replace(/\\/g, "/"));
  return !name || name.startsWith("scratch-") ? "без папки" : name;
}

// Только то, что было сказано словами: без инструментов и служебных вставок.
function spoken(content: unknown) {
  const parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  return parts
    .filter((part: any) => part?.type === "text")
    .map((part: any) =>
      String(part.text)
        .replace(/<system-reminder[\s\S]*?<\/system-reminder[^>]*>/g, "")
        .trim(),
    )
    .filter((text) => text && !text.startsWith("<") && !text.startsWith("[SYSTEM"))
    .join("\n");
}

export function transcriptPath(id: string, projects = join(homedir(), ".claude", "projects")) {
  if (!/^[\w-]+$/.test(id)) return undefined;
  try {
    return readdirSync(projects)
      .map((folder) => join(projects, folder, id + ".jsonl"))
      .find((path) => existsSync(path));
  } catch {
    return undefined;
  }
}

export function readTail(path: string) {
  const handle = openSync(path, "r");
  try {
    const size = fstatSync(handle).size;
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    readSync(handle, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString("utf8");
  } finally {
    closeSync(handle);
  }
}

export function lastMessages(path: string, count: number) {
  const text = readTail(path);
  const lines: Line[] = [];
  for (const row of text.split("\n")) {
    try {
      const entry = JSON.parse(row);
      if (entry.isMeta || entry.isSidechain || entry.isSynthetic) continue;
      if (entry.type !== "user" && entry.type !== "assistant") continue;
      const said = spoken(entry.message?.content);
      if (!said) continue;
      const who = entry.type === "user" ? "ты" : "Claude";
      const previous = lines.at(-1);
      if (previous?.who === who) previous.text += "\n" + said;
      else lines.push({ who, text: said });
    } catch {
      continue;
    }
  }
  return lines.slice(-count);
}

export function formatMessages(lines: Line[], limit: number) {
  return lines
    .map((line) => {
      // Конец ответа важнее начала: там итог и вопрос.
      const text = line.text.length > limit ? "…" + line.text.slice(-limit) : line.text;
      return `${line.who === "ты" ? "🧑 Ты" : "🤖 Claude"}:\n${text}`;
    })
    .join("\n\n");
}
