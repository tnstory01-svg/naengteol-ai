import { test as base, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// UX 원칙 회귀 검사(ux-principles.spec.js, ux-care.spec.js)가 함께 쓰는 고정 장치.
// 테스트마다 임시 로컬 DB를 쓰는 서버를 따로 띄운다(개발자의 app.db.json을 건드리지 않음).
const root = fileURLToPath(new URL("../..", import.meta.url));

export { expect };

export const test = base.extend({
  baseURL: async ({}, use) => {
    const directory = await mkdtemp(path.join(tmpdir(), "naengteol-ux-"));
    const entry = `import http from "node:http";
      import { handleRequest } from "./server.js";
      const server = http.createServer(handleRequest);
      server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", entry], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VERCEL: "",
        FRONTEND_ORIGIN: "",
        DATABASE_MODE: "local",
        SUPABASE_DB_ENABLED: "false",
        SUPABASE_URL: "",
        SUPABASE_SERVICE_ROLE_KEY: "",
        GROQ_API_KEY: "",
        GROQ_MODEL: "",
        GEMINI_API_KEY: "",
        ADMIN_EMAIL: "",
        ADMIN_PASSWORD: "",
        SESSION_COOKIE_SECURE: "false",
        LOCAL_DB_PATH: path.join(directory, "app.db.json")
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"]
    });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stderr.resume();
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("ux server startup timed out")), 5000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", () => { clearTimeout(timer); reject(new Error("ux server exited before listening")); });
        child.once("message", (message) => {
          clearTimeout(timer);
          if (Number.isInteger(message.port) && message.port > 0 && message.port < 65536) resolve(message.port);
          else reject(new Error("ux server reported an invalid port"));
        });
      });
      await use(`http://127.0.0.1:${port}`);
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
      if (child.pid) await exited;
      await rm(directory, { recursive: true, force: true });
    }
  }
});
