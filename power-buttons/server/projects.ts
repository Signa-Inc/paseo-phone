// Список проектов для нового чата: сначала закреплённые, потом свежие из общей папки.
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export function listProjects(pinned: string[], root: string, limit = 12) {
  let recent: string[] = [];
  try {
    recent = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(root, entry.name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  } catch {
    recent = [];
  }
  const first = pinned.filter((path) => existsSync(path));
  return [...first, ...recent.filter((path) => !first.includes(path))].slice(0, limit);
}

// Только имя папки: выйти из общей папки или задать путь нельзя.
export function createProject(root: string, name: string) {
  const clean = name.trim();
  const bad =
    !clean ||
    clean.length > 60 ||
    /[<>:"/\\|?*\x00-\x1f]/.test(clean) ||
    /^\.|[. ]$/.test(clean) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(clean);
  if (bad) throw new Error('такое имя папки нельзя. Без знаков \\ / : * ? " < > | и без точки в начале и конце');
  const path = join(root, clean);
  mkdirSync(path, { recursive: true });
  return path;
}
