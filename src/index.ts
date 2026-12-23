import "dotenv/config";
import http from "http";
import { startDiscordBot, stopDiscordBot } from "./bot.js";
import { flushStore, getDataDir, initStore } from "./store.js";

initStore();
console.log(`[Store] Using DATA_DIR: ${getDataDir()}`);

const port = Number(process.env.PORT) || 3000;
let botState: "starting" | "online" | "missing_token" | "login_failed" = "starting";

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed\n");
    return;
  }

  const message =
    botState === "online"
      ? "Dino Discord bot is running.\n"
      : botState === "missing_token"
        ? "Dino Discord bot is waiting for DISCORD_TOKEN.\n"
        : botState === "login_failed"
          ? "Dino Discord bot failed to log in.\n"
          : "Dino Discord bot is starting.\n";

  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(req.method === "HEAD" ? undefined : message);
});

server.listen(port, "0.0.0.0", () => {
  console.log(`[Health] Listening on port ${port}`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Bot] Received ${signal}, flushing data and shutting down...`);
  try {
    server.close();
    stopDiscordBot();
    flushStore();
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("beforeExit", () => flushStore());

if (!process.env.DISCORD_TOKEN?.trim()) {
  botState = "missing_token";
  console.warn("[Bot] DISCORD_TOKEN is not set. Add it to your environment or .env file to connect.");
} else {
  void startDiscordBot().then((started) => {
    botState = started ? "online" : "login_failed";
  });
}
