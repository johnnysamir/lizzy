import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Calcula puntos según intento ganador:
 * 1: 6 pts, 2: 5 pts, 3: 4 pts, 4: 3 pts, 5: 2 pts, 6 (o 7 en 7-8L): 1 pt.
 * Derrota: 0 pts.
 */
export function calculatePoints(attempts, won) {
  if (!won) return 0;
  const n = Number(attempts);
  if (!Number.isFinite(n) || n < 1) return 0;
  if (n <= 6) return 7 - n;
  return 1;
}

/**
 * Devuelve la fecha del lunes (YYYY-MM-DD) de la semana actual.
 * La semana comienza los lunes.
 */
export function getWeekStartKey(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0=Dom, 1=Lun, ..., 6=Sab
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diffToMonday);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function emptyStatsBlock() {
  return { points: 0, played: 0, won: 0, lost: 0 };
}

export class UserStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = { secret: "", users: {} };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
        if (parsed && typeof parsed === "object" && parsed.users) {
          this.data = parsed;
        }
      }
    } catch {
      this.data = { secret: "", users: {} };
    }
    if (!this.data.secret) {
      this.data.secret = crypto.randomBytes(32).toString("hex");
      this.save();
    }
  }

  save() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  normalizeUsername(raw) {
    return String(raw || "").trim().slice(0, 24);
  }

  hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
    const derived = crypto.scryptSync(password, salt, 64).toString("hex");
    return `${salt}:${derived}`;
  }

  verifyPassword(password, storedHash) {
    const [salt, hash] = String(storedHash || "").split(":");
    if (!salt || !hash) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }

  signToken(usernameKey) {
    const payload = Buffer.from(JSON.stringify({ u: usernameKey, iat: Date.now() })).toString("base64url");
    const sig = crypto.createHmac("sha256", this.data.secret).update(payload).digest("base64url");
    return `${payload}.${sig}`;
  }

  verifyToken(token) {
    try {
      const [payload, sig] = String(token || "").split(".");
      if (!payload || !sig) return null;
      const expected = crypto.createHmac("sha256", this.data.secret).update(payload).digest("base64url");
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return this.data.users[parsed.u] ? parsed.u : null;
    } catch {
      return null;
    }
  }

  register(usernameRaw, passwordRaw) {
    const username = this.normalizeUsername(usernameRaw);
    const password = String(passwordRaw || "");
    if (username.length < 2) throw new Error("El usuario debe tener al menos 2 caracteres.");
    if (!/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_.\- ]+$/.test(username)) {
      throw new Error("El usuario contiene caracteres no permitidos.");
    }
    if (password.length < 4) throw new Error("La contraseña debe tener al menos 4 caracteres.");

    const key = username.toLowerCase();
    if (this.data.users[key]) throw new Error("Ese nombre de usuario ya existe.");

    this.data.users[key] = {
      username,
      passwordHash: this.hashPassword(password),
      total: emptyStatsBlock(),
      weekly: {}, // weekKey -> { points, played, won, lost }
      createdAt: new Date().toISOString(),
    };
    this.save();
    return {
      token: this.signToken(key),
      user: this.publicUser(this.data.users[key]),
    };
  }

  login(usernameRaw, passwordRaw) {
    const username = this.normalizeUsername(usernameRaw);
    const key = username.toLowerCase();
    const record = this.data.users[key];
    if (!record || !this.verifyPassword(String(passwordRaw || ""), record.passwordHash)) {
      throw new Error("Usuario o contraseña incorrectos.");
    }
    return {
      token: this.signToken(key),
      user: this.publicUser(record),
    };
  }

  getUserByToken(token, date = new Date()) {
    const key = this.verifyToken(token);
    if (!key) return null;
    return this.publicUser(this.data.users[key], date);
  }

  recordGame(token, { attempts, won }, date = new Date()) {
    const key = this.verifyToken(token);
    if (!key) throw new Error("Sesión inválida.");
    const record = this.data.users[key];
    const pts = calculatePoints(attempts, won);
    const weekKey = getWeekStartKey(date);

    record.total.points += pts;
    record.total.played += 1;
    if (won) record.total.won += 1;
    else record.total.lost += 1;

    if (!record.weekly[weekKey]) record.weekly[weekKey] = emptyStatsBlock();
    const wk = record.weekly[weekKey];
    wk.points += pts;
    wk.played += 1;
    if (won) wk.won += 1;
    else wk.lost += 1;

    this.save();
    return {
      pointsEarned: pts,
      user: this.publicUser(record, date),
    };
  }

  publicUser(record, date = new Date()) {
    const weekKey = getWeekStartKey(date);
    const wk = record.weekly?.[weekKey] || emptyStatsBlock();
    return {
      username: record.username,
      total: { ...record.total },
      week: { weekStart: weekKey, ...wk },
    };
  }

  getLeaderboard(date = new Date()) {
    const weekKey = getWeekStartKey(date);
    const rows = Object.values(this.data.users).map((u) => this.publicUser(u, date));
    rows.sort((a, b) => {
      if (b.week.points !== a.week.points) return b.week.points - a.week.points;
      if (b.total.points !== a.total.points) return b.total.points - a.total.points;
      return b.week.won - a.week.won;
    });
    return { weekStart: weekKey, players: rows };
  }
}
