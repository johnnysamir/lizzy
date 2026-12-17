import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "./env.js";
import { RoomManager } from "./rooms.js";
import { UserStore } from "./store.js";
import { MariaDbStore } from "./db.js";
import { Mailer } from "./mailer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnvFile(path.join(__dirname, ".env"));

const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const MAX_JSON_BYTES = 8 * 1024;

const roomManager = new RoomManager();
const mailer = new Mailer(process.env);

const useMariaDb =
  Boolean(process.env.DB_PASS) && process.env.DB_PASS !== "CAMBIAR_CLAVE_MARIADB";

const store = useMariaDb
  ? new MariaDbStore(process.env)
  : new UserStore(path.join(__dirname, "data", "users.json"));

if (useMariaDb) {
  await store.init();
  console.log("Conectado a MariaDB:", process.env.DB_NAME || "lizzy_db");
} else {
  console.log("Modo local JSON (configura DB_PASS en .env para usar MariaDB)");
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...SECURITY_HEADERS,
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        reject(new Error("Cuerpo demasiado grande."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("JSON inválido."));
      }
    });
    req.on("error", () => reject(new Error("Error de lectura.")));
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end("Method Not Allowed");
    return;
  }

  let parsedUrl;
  let reqPath = "/";
  try {
    parsedUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    reqPath = decodeURIComponent(parsedUrl.pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end("Bad Request");
    return;
  }

  // API RAE proxy
  const raeMatch = reqPath.match(/^\/api\/rae\/([a-zA-ZñÑáéíóúüÁÉÍÓÚÜ]{2,24})$/);
  if (raeMatch && req.method === "GET") {
    try {
      const upstream = await fetch(`https://rae-api.com/api/words/${encodeURIComponent(raeMatch[1])}`, {
        headers: { "User-Agent": "LizzyWordGame/2.3" },
        signal: AbortSignal.timeout(5000),
      });
      const body = await upstream.text();
      res.writeHead(upstream.status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        ...SECURITY_HEADERS,
      });
      res.end(body);
    } catch {
      sendJson(res, 502, { ok: false, error: "RAE_UNAVAILABLE" });
    }
    return;
  }

  // API Autenticación, Activación, Recuperación, Puntuación y Ranking
  if (reqPath === "/api/auth/register" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (useMariaDb) {
        const reg = await store.register({
          username: body.username,
          email: body.email,
          password: body.password,
        });
        await mailer.sendActivationEmail({
          to: reg.email,
          username: reg.username,
          token: reg.activationToken,
        });
        sendJson(res, 201, {
          pendingActivation: true,
          message: "Cuenta creada. Revisa tu correo para activarla antes de iniciar sesión.",
        });
      } else {
        const result = store.register(body.username, body.password);
        sendJson(res, 201, result);
      }
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  if (reqPath === "/api/auth/activate" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (!useMariaDb) {
        sendJson(res, 200, { ok: true });
        return;
      }
      const resAct = await store.activate(body.token);
      sendJson(res, 200, { ok: true, username: resAct.username });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  if (reqPath === "/api/auth/login" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
      const userAgent = req.headers["user-agent"] || "";
      const result = useMariaDb
        ? await store.login({
            identifier: body.identifier || body.username,
            password: body.password,
            ip: String(ip).split(",")[0].trim(),
            userAgent,
          })
        : store.login(body.identifier || body.username, body.password);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 401, { error: err.message });
    }
    return;
  }

  if (reqPath === "/api/auth/forgot" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (useMariaDb) {
        const info = await store.requestPasswordReset(body.email);
        if (info) {
          await mailer.sendRecoveryEmail({
            to: info.email,
            username: info.username,
            token: info.resetToken,
          });
        }
      }
      sendJson(res, 200, {
        ok: true,
        message: "Si el correo está registrado, enviamos instrucciones para recuperar tu contraseña.",
      });
    } catch {
      sendJson(res, 400, { error: "No se pudo procesar la solicitud." });
    }
    return;
  }

  if (reqPath === "/api/auth/reset" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (!useMariaDb) {
        sendJson(res, 400, { error: "Recuperación disponible solo con MariaDB." });
        return;
      }
      await store.resetPassword({ token: body.token, password: body.password });
      sendJson(res, 200, { ok: true, message: "Contraseña actualizada. Ya puedes iniciar sesión." });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  if (reqPath === "/api/auth/me" && req.method === "GET") {
    const auth = req.headers.authorization || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const user = await store.getUserByToken(token);
    if (!user) {
      sendJson(res, 401, { error: "Sesión no válida." });
      return;
    }
    sendJson(res, 200, { user });
    return;
  }

  if (reqPath === "/api/scores" && req.method === "POST") {
    try {
      const auth = req.headers.authorization || "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const body = await readJsonBody(req);
      const result = await store.recordGame(token, {
        mode: body.mode,
        wordLength: body.wordLength,
        attempts: body.attempts,
        won: Boolean(body.won),
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 401, { error: err.message });
    }
    return;
  }

  if (reqPath === "/api/leaderboard" && req.method === "GET") {
    const week = parsedUrl.searchParams.get("week") || "";
    const lb = await store.getLeaderboard(week);
    sendJson(res, 200, lb);
    return;
  }

  // API Multijugador (Salas)
  if (reqPath === "/api/rooms" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const created = roomManager.createRoom({
        mode: body.mode,
        length: body.length,
        maxRounds: body.maxRounds,
        hostName: body.hostName,
      });
      sendJson(res, 201, created);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  const sseMatch = reqPath.match(/^\/api\/rooms\/([A-Za-z0-9]{4,8})\/events$/);
  if (sseMatch && req.method === "GET") {
    const playerId = parsedUrl.searchParams.get("playerId") || "";
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...SECURITY_HEADERS,
    });
    const ok = roomManager.addListener(sseMatch[1], res, playerId);
    if (!ok) {
      res.write(`event: room_error\ndata: ${JSON.stringify({ error: "Sala no encontrada" })}\n\n`);
      res.end();
      return;
    }
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(": keepalive\n\n");
    }, 25000);
    res.on("close", () => clearInterval(heartbeat));
    return;
  }

  const roomActionMatch = reqPath.match(/^\/api\/rooms\/([A-Za-z0-9]{4,8})\/(join|guess|rematch)$/);
  if (roomActionMatch && req.method === "POST") {
    const [, code, action] = roomActionMatch;
    try {
      const body = await readJsonBody(req);
      if (action === "join") {
        const joined = roomManager.joinRoom(code, body.playerName);
        if (!joined) {
          sendJson(res, 404, { error: "Sala no encontrada." });
          return;
        }
        sendJson(res, 200, joined);
        return;
      }
      if (action === "guess") {
        const room = roomManager.submitGuess({
          code,
          playerId: body.playerId,
          word: body.word,
          allowAny: Boolean(body.allowAny),
        });
        sendJson(res, 200, { room });
        return;
      }
      if (action === "rematch") {
        const room = roomManager.rematch(code, body.playerId, {
          newSeries: Boolean(body.newSeries),
        });
        sendJson(res, 200, { room });
        return;
      }
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  // Archivos estáticos
  if (reqPath === "/") reqPath = "/index.html";

  const resolved = path.resolve(PUBLIC_DIR, `.${reqPath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, "index.html")) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end("Forbidden");
    return;
  }

  fs.stat(resolved, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stats.size,
      "Cache-Control": ext === ".png" || ext === ".mp4" ? "public, max-age=86400" : "no-cache",
      ...SECURITY_HEADERS,
    });

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(resolved);
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Lizzy v2.3.0 disponible en http://${HOST}:${PORT}`);
});
