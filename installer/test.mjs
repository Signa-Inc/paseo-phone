// Проверка установщика целиком: настоящая служба Paseo на своём порту и в своей папке, вместо Telegram — заглушка.
//   node tools/build-installer.mjs && node installer/test.mjs [название сценария]
// Программы, автозапуск и настройки этого компьютера не трогаются. Нужен установленный Paseo.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const installer = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "install.cmd");
const { version } = JSON.parse(readFileSync(join(dirname(installer), "..", "power-buttons", "package.json"), "utf8"));
const paseo = join(process.env.LOCALAPPDATA, "Programs", "Paseo", "resources", "bin", "paseo.cmd");

// Заглушка Telegram. behavior: press — «человек» нажимает кнопку, updates — что отвечать на getUpdates.
async function fakeTelegram(behavior) {
  const sent = [];
  let queue = [];
  let id = 1;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const reply = (data, code = 200) => {
      response.writeHead(code, { "content-type": "application/json" });
      response.end(typeof data === "string" ? data : JSON.stringify(data));
    };
    const url = request.url;
    if (url === "/latest") return behavior.latest ? reply(behavior.latest(port)) : reply({}, 404);
    if (url === "/newer.cmd") return reply(behavior.newer);
    const method = url.split("/").at(-1);
    if (behavior.badToken) return reply({ ok: false, error_code: 401, description: "Unauthorized" }, 401);
    if (method === "getMe") return reply({ ok: true, result: { username: "test_bot" } });
    if (method === "getUpdates") {
      if (behavior.updates === "conflict") return reply({ ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" }, 409);
      if (behavior.updates === "offline") return request.socket.destroy();
      if (JSON.parse(body).offset !== -1) for (let i = 0; i < 10 && !queue.length; i++) await new Promise((done) => setTimeout(done, 100));
      return reply({ ok: true, result: queue.splice(0) });
    }
    if (method === "sendMessage") {
      const text = body.startsWith("{") ? JSON.parse(body).text : new URLSearchParams(body).get("text");
      sent.push(text);
      if (behavior.press !== false && body.includes("check")) {
        queue.push({ update_id: id++, callback_query: { id: "c", data: "check", from: { id: 7 }, message: { message_id: 1, chat: { type: "private" } } } });
      }
    }
    reply({ ok: true, result: { message_id: id++ } });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  return { port, sent, close: () => (server.closeAllConnections(), server.close()) };
}

let nextPort = 17600 + (process.pid % 300) * 10;
async function computer(behavior) {
  const root = mkdtempSync(join(tmpdir(), "phone-test-"));
  const telegram = await fakeTelegram(behavior);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PASEO|PHONE)_/i.test(name)));
  Object.assign(env, {
    PHONE_TEST: "1", PHONE_TOKEN: "111:test", PHONE_CHAT: "7", PHONE_AGENTS: "claude,codex",
    PASEO_HOME: join(root, "home"), PHONE_DIR: join(root, "app"), PHONE_PORT: String(nextPort++),
    PHONE_TELEGRAM: `http://127.0.0.1:${telegram.port}`,
  });
  const phone = join(root, "home", "phone.json");
  return {
    root, telegram,
    install: (extra = {}, file = installer) =>
      new Promise((done) =>
        execFile("cmd.exe", ["/d", "/c", file], { env: { ...env, ...extra }, windowsHide: true, maxBuffer: 1e7, timeout: 400_000 }, (error, stdout, stderr) =>
          done({ code: error ? error.code : 0, out: stdout + stderr })),
      ),
    settings: () => JSON.parse(readFileSync(phone, "utf8")),
    change: (values) => writeFileSync(phone, JSON.stringify({ ...JSON.parse(readFileSync(phone, "utf8")), ...values })),
    log: () => readFileSync(join(root, "app", "install.log"), "utf8"),
    async close() {
      await new Promise((done) => execFile("cmd.exe", ["/d", "/c", paseo, "daemon", "stop", "--force", "--home", join(root, "home")], { env, windowsHide: true }, done));
      telegram.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    },
  };
}

const scenarios = {
  async "установка, обновление, починка"() {
    const pc = await computer({});
    try {
      let run = await pc.install();
      assert.equal(run.code, 0, run.out);
      assert.match(run.out, /Нажатие дошло[\s\S]*Версия/);
      assert.ok(pc.telegram.sent.some((text) => /Бот работает/.test(text)));
      assert.equal(pc.settings().version, version);
      assert.deepEqual(pc.settings().agents, ["claude", "codex"]);
      assert.ok(!pc.log().includes("111:test"));
      pc.change({ version: "1.4.0", pinned: ["E:\\x"], agents: ["codex"] });
      writeFileSync(join(pc.root, "app", "power-buttons", "stale.ts"), "");
      // Папку установки находит сам, хотя по умолчанию она теперь другая.
      run = await pc.install({ PHONE_MODE: "1", PHONE_TOKEN: "не должен понадобиться", PHONE_DIR: join(pc.root, "elsewhere") });
      assert.ok(run.out.includes(join(pc.root, "app")) && !existsSync(join(pc.root, "elsewhere")));
      assert.equal(run.code, 0, run.out);
      assert.deepEqual([pc.settings().version, pc.settings().pinned, pc.settings().agents, pc.settings().token], [version, ["E:\\x"], ["codex"], "111:test"]);
      assert.ok(!existsSync(join(pc.root, "app", "power-buttons", "stale.ts")));
      pc.change({ version: "99.0.0" });
      run = await pc.install({ PHONE_MODE: "1" });
      assert.equal(run.code, 0, run.out);
      assert.match(run.out, /новее этого файла/);
      assert.equal(pc.settings().version, "99.0.0");
      mkdirSync(join(pc.root, "app", ".git"));
      pc.change({ version: "1.0.0" });
      run = await pc.install({ PHONE_MODE: "1" });
      assert.match(run.out, /папка разработчика/);
      assert.equal(pc.settings().version, "1.0.0");
    } finally { await pc.close(); }
  },
  async "сломанная версия откатывается"() {
    const pc = await computer({});
    try {
      assert.equal((await pc.install()).code, 0);
      pc.change({ version: "1.4.0" });
      const broken = join(pc.root, "broken.cmd");
      const text = readFileSync(installer, "utf8");
      const zip = join(pc.root, "p.zip");
      const files = join(pc.root, "files");
      writeFileSync(zip, Buffer.from(text.match(/\$payload = '([^']+)'/)[1], "base64"));
      const shell = (command) => execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { windowsHide: true });
      shell(`Expand-Archive '${zip}' '${files}'`);
      writeFileSync(join(files, "power-buttons", "index.server.ts"), "throw new Error('поломка');");
      shell(`Remove-Item '${zip}'; Compress-Archive '${files}\\*' '${zip}'`);
      writeFileSync(broken, text.replace(/\$payload = '[^']+'/, () => `$payload = '${readFileSync(zip).toString("base64")}'`));
      const run = await pc.install({ PHONE_MODE: "1" }, broken);
      assert.equal(run.code, 1, run.out);
      assert.match(run.out, /НЕ завершена[\s\S]*Вернул прежнюю версию/);
      assert.equal(pc.settings().version, "1.4.0");
      assert.ok(readFileSync(join(pc.root, "app", "power-buttons", "index.server.ts"), "utf8").includes("contribute"));
    } finally { await pc.close(); }
  },
  async "неверный токен"() { await fails({ badToken: true }, /не принимает токен/); },
  async "бот запущен в другом месте"() { await fails({ updates: "conflict" }, /уже запущен где-то ещё/); },
  async "нет связи с Telegram"() { await fails({ updates: "offline" }, /попытка 3 из 3[\s\S]*не достучался до Telegram/); },
  async "кнопку не нажали"() { await fails({ press: false }, /нажатие кнопки не дошло/); },
  async "есть версия новее"() {
    const pc = await computer({
      latest: (port) => ({ tag_name: "v98.0.0", assets: [{ name: "install.cmd", browser_download_url: `http://127.0.0.1:${port}/newer.cmd` }] }),
      newer: "@echo off\r\necho NEWER nested=%PHONE_NESTED%\r\nexit /b 7\r\n#PS#\r\n$version = '98.0.0'\r\n",
    });
    try {
      const run = await pc.install();
      assert.equal(run.code, 7, run.out);
      assert.match(run.out, /NEWER nested=1/);
    } finally { await pc.close(); }
  },
};
async function fails(behavior, reason) {
  const pc = await computer(behavior);
  try {
    const run = await pc.install();
    assert.equal(run.code, 1, run.out);
    assert.match(run.out, reason);
    assert.match(run.out, /НЕ завершена/);
    assert.ok(!run.out.includes("Готово, всё проверено"));
  } finally { await pc.close(); }
}

// Не больше трёх служб сразу, чтобы не нагружать компьютер.
const queue = Object.entries(scenarios).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]));
let failed = 0;
await Promise.all([0, 1, 2].map(async () => {
  while (queue.length) {
    const [name, run] = queue.shift();
    const start = Date.now();
    try {
      await run();
      console.log(`OK: ${name} (${Math.round((Date.now() - start) / 1000)} с)`);
    } catch (error) {
      failed++;
      console.log(`ОШИБКА: ${name}\n${String(error.message).slice(0, 3500)}`);
    }
  }
}));
process.exit(failed ? 1 : 0);
