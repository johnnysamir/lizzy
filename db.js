import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { calculatePoints, getWeekStartKey } from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Devuelve { weekStart, weekEnd } (lunes a domingo) en formato YYYY-MM-DD.
 */
export function getWeekRange(date = new Date()) {
  const weekStart = getWeekStartKey(date);
  const [y, m, d] = weekStart.split("-").map(Number);
  const sun = new Date(y, m - 1, d + 6);
  const yy = sun.getFullYear();
  const mm = String(sun.getMonth() + 1).padStart(2, "0");
  const dd = String(sun.getDate()).padStart(2, "0");
  return { weekStart, weekEnd: `${yy}-${mm}-${dd}` };
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const [salt, hash] = String(storedHash || "").split(":");
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export class MariaDbStore {
  constructor(env = process.env) {
    this.secret = env.AUTH_SECRET || crypto.randomBytes(32).toString("hex");
    this.pool = mysql.createPool({
      host: env.DB_HOST || "127.0.0.1",
      port: Number(env.DB_PORT) || 3306,
      user: env.DB_USER || "lizzy_user",
      password: env.DB_PASS || "",
      database: env.DB_NAME || "lizzy_db",
      waitForConnections: true,
      connectionLimit: 10,
      dateStrings: true,
    });
  }

  async init() {
    const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
    const statements = schema
      .split(/;\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await this.pool.query(stmt);
    }
  }

  signToken(userId) {
    const payload = Buffer.from(JSON.stringify({ uid: Number(userId), iat: Date.now() })).toString("base64url");
    const sig = crypto.createHmac("sha256", this.secret).update(payload).digest("base64url");
    return `${payload}.${sig}`;
  }

  verifyToken(token) {
    try {
      const [payload, sig] = String(token || "").split(".");
      if (!payload || !sig) return null;
      const expected = crypto.createHmac("sha256", this.secret).update(payload).digest("base64url");
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return Number.isInteger(parsed.uid) ? parsed.uid : null;
    } catch {
      return null;
    }
  }

  async register({ username: rawUser, email: rawEmail, password: rawPass }) {
    const username = String(rawUser || "").trim().slice(0, 24);
    const email = String(rawEmail || "").trim().slice(0, 160);
    const password = String(rawPass || "");

    if (username.length < 2) throw new Error("El usuario debe tener al menos 2 caracteres.");
    if (!/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_.\- ]+$/.test(username)) {
      throw new Error("El usuario contiene caracteres no permitidos.");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Ingresa un correo electrónico válido.");
    }
    if (password.length < 4) throw new Error("La contraseña debe tener al menos 4 caracteres.");

    const usernameLower = username.toLowerCase();
    const emailLower = email.toLowerCase();

    const [existing] = await this.pool.query(
      "SELECT id FROM users WHERE username_lower = ? OR email_lower = ? LIMIT 1",
      [usernameLower, emailLower]
    );
    if (existing.length > 0) {
      throw new Error("El usuario o correo ya está registrado.");
    }

    const activationToken = crypto.randomBytes(24).toString("hex");
    const tokenHash = sha256Hex(activationToken);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const passHash = hashPassword(password);

    await this.pool.query(
      `INSERT INTO users (username, username_lower, email, email_lower, password_hash, is_active, activation_token_hash, activation_expires_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      [username, usernameLower, email, emailLower, passHash, tokenHash, expiresAt]
    );

    return { activationToken, username, email };
  }

  async activate(token) {
    const clean = String(token || "").trim();
    if (!clean) throw new Error("Token de activación inválido.");
    const tokenHash = sha256Hex(clean);
    const [rows] = await this.pool.query(
      "SELECT id, username, activation_expires_at FROM users WHERE activation_token_hash = ? LIMIT 1",
      [tokenHash]
    );
    if (rows.length === 0) throw new Error("El enlace de activación no es válido o ya fue usado.");
    const row = rows[0];
    if (row.activation_expires_at && new Date(row.activation_expires_at) < new Date()) {
      throw new Error("El enlace de activación expiró.");
    }
    await this.pool.query(
      "UPDATE users SET is_active = 1, activation_token_hash = NULL, activation_expires_at = NULL WHERE id = ?",
      [row.id]
    );
    return { username: row.username };
  }

  async login({ identifier, password, ip = "", userAgent = "" }) {
    const cleanId = String(identifier || "").trim().toLowerCase();
    const [rows] = await this.pool.query(
      "SELECT id, username, email, password_hash, is_active FROM users WHERE username_lower = ? OR email_lower = ? LIMIT 1",
      [cleanId, cleanId]
    );
    if (rows.length === 0 || !verifyPassword(String(password || ""), rows[0].password_hash)) {
      throw new Error("Usuario/correo o contraseña incorrectos.");
    }
    const row = rows[0];
    if (!row.is_active) {
      throw new Error("Tu cuenta aún no está activada. Revisa tu correo electrónico.");
    }

    await this.pool.query(
      "INSERT INTO user_logins (user_id, ip, user_agent) VALUES (?, ?, ?)",
      [row.id, String(ip).slice(0, 64), String(userAgent).slice(0, 255)]
    );

    const user = await this.getUserProfile(row.id);
    return { token: this.signToken(row.id), user };
  }

  async requestPasswordReset(emailRaw) {
    const emailLower = String(emailRaw || "").trim().toLowerCase();
    const [rows] = await this.pool.query(
      "SELECT id, username, email FROM users WHERE email_lower = ? LIMIT 1",
      [emailLower]
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    const resetToken = crypto.randomBytes(24).toString("hex");
    const resetHash = sha256Hex(resetToken);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await this.pool.query(
      "UPDATE users SET reset_token_hash = ?, reset_expires_at = ? WHERE id = ?",
      [resetHash, expiresAt, row.id]
    );
    return { resetToken, username: row.username, email: row.email };
  }

  async resetPassword({ token, password }) {
    const clean = String(token || "").trim();
    const newPass = String(password || "");
    if (!clean) throw new Error("Token de recuperación inválido.");
    if (newPass.length < 4) throw new Error("La contraseña debe tener al menos 4 caracteres.");

    const tokenHash = sha256Hex(clean);
    const [rows] = await this.pool.query(
      "SELECT id, reset_expires_at FROM users WHERE reset_token_hash = ? LIMIT 1",
      [tokenHash]
    );
    if (rows.length === 0) throw new Error("El enlace de recuperación no es válido o ya fue usado.");
    if (rows[0].reset_expires_at && new Date(rows[0].reset_expires_at) < new Date()) {
      throw new Error("El enlace de recuperación expiró.");
    }
    const passHash = hashPassword(newPass);
    await this.pool.query(
      "UPDATE users SET password_hash = ?, is_active = 1, reset_token_hash = NULL, reset_expires_at = NULL WHERE id = ?",
      [passHash, rows[0].id]
    );
    return { ok: true };
  }

  async getUserByToken(token) {
    const uid = this.verifyToken(token);
    if (!uid) return null;
    return this.getUserProfile(uid);
  }

  async getUserProfile(userId, date = new Date()) {
    const { weekStart, weekEnd } = getWeekRange(date);
    const [users] = await this.pool.query(
      "SELECT id, username, email, is_active FROM users WHERE id = ? LIMIT 1",
      [userId]
    );
    if (users.length === 0) return null;

    const [totRows] = await this.pool.query(
      `SELECT COALESCE(SUM(points),0) AS points, COUNT(*) AS played,
              COALESCE(SUM(won),0) AS won, COALESCE(SUM(1 - won),0) AS lost
       FROM user_scores WHERE user_id = ?`,
      [userId]
    );
    const [wkRows] = await this.pool.query(
      `SELECT COALESCE(SUM(points),0) AS points, COUNT(*) AS played,
              COALESCE(SUM(won),0) AS won, COALESCE(SUM(1 - won),0) AS lost
       FROM user_scores WHERE user_id = ? AND week_start = ?`,
      [userId, weekStart]
    );

    const t = totRows[0];
    const w = wkRows[0];
    return {
      username: users[0].username,
      email: users[0].email,
      total: {
        points: Number(t.points),
        played: Number(t.played),
        won: Number(t.won),
        lost: Number(t.lost),
      },
      week: {
        weekStart,
        weekEnd,
        points: Number(w.points),
        played: Number(w.played),
        won: Number(w.won),
        lost: Number(w.lost),
      },
    };
  }

  async recordGame(token, { mode = "daily", wordLength = 5, attempts, won }, date = new Date()) {
    const uid = this.verifyToken(token);
    if (!uid) throw new Error("Sesión inválida.");

    const pts = calculatePoints(attempts, won);
    const { weekStart, weekEnd } = getWeekRange(date);

    await this.pool.query(
      `INSERT INTO user_scores (user_id, mode, word_length, attempts, won, points, week_start, week_end)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid, String(mode).slice(0, 20), Number(wordLength) || 5, Number(attempts) || 0, won ? 1 : 0, pts, weekStart, weekEnd]
    );

    await this.refreshWeeklyTop10(weekStart, weekEnd);
    const user = await this.getUserProfile(uid, date);
    return { pointsEarned: pts, user };
  }

  async refreshWeeklyTop10(weekStart, weekEnd) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("DELETE FROM weekly_top10 WHERE week_start = ?", [weekStart]);

      const [topRows] = await conn.query(
        `SELECT u.id AS user_id, u.username,
                COALESCE(SUM(s.points),0) AS points,
                COUNT(s.id) AS played,
                COALESCE(SUM(s.won),0) AS won,
                COALESCE(SUM(1 - s.won),0) AS lost
         FROM user_scores s
         JOIN users u ON u.id = s.user_id
         WHERE s.week_start = ?
         GROUP BY u.id, u.username
         ORDER BY points DESC, won DESC, played ASC
         LIMIT 10`,
        [weekStart]
      );

      for (let i = 0; i < topRows.length; i++) {
        const r = topRows[i];
        await conn.query(
          `INSERT INTO weekly_top10 (week_start, week_end, rank_pos, user_id, username, points, played, won, lost)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [weekStart, weekEnd, i + 1, r.user_id, r.username, Number(r.points), Number(r.played), Number(r.won), Number(r.lost)]
        );
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async getLeaderboard(requestedWeekStart = "") {
    const current = getWeekRange(new Date());
    const weekStart = /^\d{4}-\d{2}-\d{2}$/.test(requestedWeekStart)
      ? requestedWeekStart
      : current.weekStart;
    const [y, m, d] = weekStart.split("-").map(Number);
    const sun = new Date(y, m - 1, d + 6);
    const weekEnd = `${sun.getFullYear()}-${String(sun.getMonth() + 1).padStart(2, "0")}-${String(sun.getDate()).padStart(2, "0")}`;

    const [weeksRows] = await this.pool.query(
      "SELECT DISTINCT week_start, week_end FROM weekly_top10 ORDER BY week_start DESC LIMIT 20"
    );
    const availableWeeks = weeksRows.map((w) => ({
      weekStart: w.week_start,
      weekEnd: w.week_end,
    }));
    if (!availableWeeks.some((w) => w.weekStart === current.weekStart)) {
      availableWeeks.unshift({ weekStart: current.weekStart, weekEnd: current.weekEnd });
    }

    const [top10Rows] = await this.pool.query(
      `SELECT rank_pos, username, points, played, won, lost
       FROM weekly_top10
       WHERE week_start = ?
       ORDER BY rank_pos ASC`,
      [weekStart]
    );

    const [playerRows] = await this.pool.query(
      `SELECT u.id, u.username,
              COALESCE(SUM(s.points),0) AS tot_points,
              COUNT(s.id) AS tot_played,
              COALESCE(SUM(s.won),0) AS tot_won,
              COALESCE(SUM(1 - s.won),0) AS tot_lost,
              COALESCE(SUM(CASE WHEN s.week_start = ? THEN s.points ELSE 0 END),0) AS wk_points,
              COALESCE(SUM(CASE WHEN s.week_start = ? THEN 1 ELSE 0 END),0) AS wk_played,
              COALESCE(SUM(CASE WHEN s.week_start = ? THEN s.won ELSE 0 END),0) AS wk_won,
              COALESCE(SUM(CASE WHEN s.week_start = ? THEN 1 - s.won ELSE 0 END),0) AS wk_lost
       FROM users u
       LEFT JOIN user_scores s ON s.user_id = u.id
       WHERE u.is_active = 1
       GROUP BY u.id, u.username
       ORDER BY wk_points DESC, tot_points DESC, wk_won DESC`,
      [weekStart, weekStart, weekStart, weekStart]
    );

    return {
      weekStart,
      weekEnd,
      availableWeeks,
      top10: top10Rows.map((r) => ({
        rank: Number(r.rank_pos),
        username: r.username,
        points: Number(r.points),
        played: Number(r.played),
        won: Number(r.won),
        lost: Number(r.lost),
      })),
      players: playerRows.map((p) => ({
        username: p.username,
        week: {
          weekStart,
          weekEnd,
          points: Number(p.wk_points),
          played: Number(p.wk_played),
          won: Number(p.wk_won),
          lost: Number(p.wk_lost),
        },
        total: {
          points: Number(p.tot_points),
          played: Number(p.tot_played),
          won: Number(p.tot_won),
          lost: Number(p.tot_lost),
        },
      })),
    };
  }
}
