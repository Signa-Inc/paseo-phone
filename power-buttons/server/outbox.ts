// Сообщения от агентов в приложениях и CLI: они кладут файл в папку, бот отправляет.
// Токен агентам не нужен. Ответ на вопрос бот кладёт рядом, в файл .answer.
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paseoHome } from "./config";

export const OUTBOX = join(paseoHome(), "outbox");

export type Note = {
  id: string;
  kind: "say" | "ask" | "file";
  text: string;
  project: string;
  chat: string;
  files?: string[]; // полные пути, только для file
  agent?: string; // чат Paseo, из которого отправили
};

export function takeNotes(directory = OUTBOX) {
  let files: string[] = [];
  try {
    files = readdirSync(directory).filter((file) => file.endsWith(".json"));
  } catch {
    return [];
  }
  const notes: Note[] = [];
  for (const file of files) {
    const path = join(directory, file);
    try {
      const note = JSON.parse(readFileSync(path, "utf8"));
      if (/^[\w-]+$/.test(note.id) && typeof note.text === "string") notes.push(note);
      unlinkSync(path);
    } catch {
      continue;
    }
  }
  return notes;
}

export function writeAnswer(id: string, text: string, directory = OUTBOX) {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, id + ".answer");
  writeFileSync(path + ".tmp", text);
  renameSync(path + ".tmp", path);
}
