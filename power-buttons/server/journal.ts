// Журнал переписки из Telegram в папке проекта. Его читают Claude Code и Codex,
// чтобы на компьютере было видно, что ты отвечал с телефона.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEEP_ENTRIES = 40;
const ENTRY_LIMIT = 1500;

export function writeJournal(project: string, who: string, chat: string, text: string, now = new Date()) {
  if (!project || !existsSync(project)) return;
  const directory = join(project, ".telegram-files");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, ".gitignore"), "*\n");
  const file = join(directory, "journal.md");
  let entries: string[] = [];
  try {
    entries = readFileSync(file, "utf8").split(/\n(?=## )/).filter((entry) => entry.startsWith("## "));
  } catch {
    entries = [];
  }
  const two = (value: number) => String(value).padStart(2, "0");
  const time = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`;
  // Заголовки внутри текста сдвигаются, чтобы не ломать разбиение на записи.
  const body = text.slice(0, ENTRY_LIMIT).replace(/^## /gm, "### ");
  entries.push(`## ${time} · ${who} · ${chat}\n${body.trim()}\n`);
  writeFileSync(file, entries.slice(-KEEP_ENTRIES).map((entry) => entry.trimEnd() + "\n").join("\n"));
}
