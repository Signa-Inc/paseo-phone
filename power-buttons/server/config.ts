// Настройки этого компьютера: их записывает установщик в ~/.paseo/phone.json.
import { readFileSync } from "node:fs";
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
};

export const paseoHome = () => process.env.PASEO_HOME || join(homedir(), ".paseo");

export function readConfig(file = join(paseoHome(), "phone.json")): Config {
  let data: any = {};
  try {
    data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    data = {};
  }
  return {
    token: String(data.token ?? ""),
    chat: String(data.chat ?? ""),
    projectsRoot: String(data.projectsRoot || join(homedir(), "PaseoProjects")),
    pinned: Array.isArray(data.pinned) ? data.pinned.map(String) : [],
    python: String(data.python || "python"),
    ffmpeg: String(data.ffmpeg || "ffmpeg"),
    paseoDir: String(data.paseoDir || join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Programs", "Paseo")),
  };
}
