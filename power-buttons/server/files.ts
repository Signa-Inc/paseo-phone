// Присланные фото и файлы складываются в папку .telegram-files внутри проекта.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export function safeName(name: string) {
  return basename(name.replace(/\\/g, "/")).replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^\.+/, "").slice(-80) || "file";
}

export function saveFile(projectDirectory: string, name: string, data: Buffer, stamp = Date.now()) {
  const directory = join(projectDirectory, ".telegram-files");
  mkdirSync(directory, { recursive: true });
  // Чтобы присланное не попало в git вместе с проектом.
  writeFileSync(join(directory, ".gitignore"), "*\n");
  const path = join(directory, `${stamp}-${safeName(name)}`);
  writeFileSync(path, data);
  return path;
}
