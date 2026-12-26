// Настройки этого компьютера: их записывает установщик в ~/.paseo/phone.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Config = {
  token: string;
  chat: string;
  projectsRoot: string;
  pinned: string[];
  python: string; // чем распознавать голосовые
  ffmpeg: string;
  paseoDir: string; // куда установлен Paseo
  agents: string[]; // какие агенты подключены в боте
};

export const paseoHome = () => process.env.PASEO_HOME || join(homedir(), ".paseo");

export function readConfig(file = join(paseoHome(), "phone.json")): Config {
  let data: any = {};
  try {
    data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    data = {};
  }
  const agents = [data.agents].flat().filter((name) => name === "claude" || name === "codex");
  return {
    agents: agents.length ? agents : ["claude", "codex"],
    token: String(data.token ?? ""),
    chat: String(data.chat ?? ""),
    projectsRoot: String(data.projectsRoot || join(homedir(), "PaseoProjects")),
    pinned: Array.isArray(data.pinned) ? data.pinned.map(String) : [],
    python: String(data.python || "python"),
    ffmpeg: String(data.ffmpeg || "ffmpeg"),
    paseoDir: String(data.paseoDir || join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Programs", "Paseo")),
  };
}

export function saveAgents(agents: string[], file = join(paseoHome(), "phone.json")) {
  let data: any = {};
  try {
    data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    data = {};
  }
  mkdirSync(paseoHome(), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...data, agents }, null, 2));
}
