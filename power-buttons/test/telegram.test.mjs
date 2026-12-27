// Сбой Telegram не теряет сообщение. Настоящие ключи и сеть не используются.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "home-"));
process.env.USERPROFILE = process.env.HOME = home;
assert.equal(homedir(), home);
mkdirSync(join(home, "Documents"));
writeFileSync(join(home, "Documents", "API.txt"), "PASEO_BOT=test\nPASEO_CHAT=7\n");
const { telegramApi } = await import("../server/telegram.ts");

const waits = [];
globalThis.setTimeout = ((real) => (run, ms) => (ms < 45_000 ? (waits.push(ms), real(run, 0)) : real(run, ms)))(setTimeout);
const answers = [
  () => new Response("<html>502</html>", { status: 502 }),
  () => Response.json({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 7 } }),
  () => { throw new Error("сеть"); },
  () => Response.json({ ok: true, result: { message_id: 1 } }),
];
globalThis.fetch = async () => answers.shift()();
assert.deepEqual(await telegramApi("sendMessage", { text: "x" }), { message_id: 1 });
assert.deepEqual(waits, [2000, 7000, 30_000]);

// Настоящая ошибка не повторяется.
answers.push(() => Response.json({ ok: false, error_code: 400, description: "Bad Request" }));
await assert.rejects(telegramApi("sendMessage", {}), /Bad Request/);

// Файл уходит формой, а не JSON.
let request;
globalThis.fetch = async (url, init) => ((request = init), Response.json({ ok: true, result: { message_id: 2 } }));
const form = new FormData();
form.set("document", new Blob(["x"]), "a.txt");
await telegramApi("sendDocument", form);
assert.equal(request.body, form);
assert.equal(request.headers, undefined);
console.log("OK: связь с Telegram проверена");
