import nodemailer from "nodemailer";

export class Mailer {
  constructor(env = process.env) {
    this.from = env.SMTP_FROM || "Lizzy <no-reply@jvargas.com.ar>";
    this.appUrl = (env.APP_URL || "https://jvargas.com.ar/lizzy").replace(/\/+$/, "");

    if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
      this.transporter = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT) || 587,
        secure: env.SMTP_SECURE === "true",
        auth: {
          user: env.SMTP_USER,
          pass: env.SMTP_PASS,
        },
      });
    } else if (env.USE_SENDMAIL === "true") {
      this.transporter = nodemailer.createTransport({
        sendmail: true,
        newline: "unix",
        path: "/usr/sbin/sendmail",
      });
    } else {
      this.transporter = null;
    }
  }

  async sendActivationEmail({ to, username, token }) {
    const link = `${this.appUrl}/?activar=${encodeURIComponent(token)}`;
    const subject = "Activa tu cuenta en Lizzy";
    const text = `Hola ${username},\n\nActiva tu cuenta en Lizzy haciendo clic en este enlace:\n${link}\n\nSi no creaste esta cuenta, ignora este mensaje.`;
    const html = `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:20px;background:#0f172a;color:#f8fafc;border-radius:12px">
        <h2 style="color:#14b8a6;margin-top:0">¡Bienvenido a Lizzy, ${escapeHtml(username)}!</h2>
        <p>Para guardar tu puntuación en el ranking semanal y total, activa tu cuenta haciendo clic aquí:</p>
        <p style="margin:24px 0">
          <a href="${link}" style="background:#14b8a6;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Activar mi cuenta</a>
        </p>
        <p style="font-size:12px;color:#94a3b8">O copia este enlace: ${link}</p>
      </div>`;
    return this.send({ to, subject, text, html });
  }

  async sendRecoveryEmail({ to, username, token }) {
    const link = `${this.appUrl}/?recuperar=${encodeURIComponent(token)}`;
    const subject = "Recupera tu contraseña de Lizzy";
    const text = `Hola ${username},\n\nPara restablecer tu contraseña en Lizzy entra a:\n${link}\n\nEl enlace expira en 1 hora.`;
    const html = `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:20px;background:#0f172a;color:#f8fafc;border-radius:12px">
        <h2 style="color:#f97316;margin-top:0">Recuperar contraseña — Lizzy</h2>
        <p>Hola ${escapeHtml(username)}, recibimos una solicitud para cambiar tu contraseña:</p>
        <p style="margin:24px 0">
          <a href="${link}" style="background:#f97316;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Cambiar contraseña</a>
        </p>
        <p style="font-size:12px;color:#94a3b8">Este enlace expira en 1 hora. Si no lo pediste, ignora este correo.</p>
      </div>`;
    return this.send({ to, subject, text, html });
  }

  async send({ to, subject, text, html }) {
    if (!this.transporter) {
      console.log(`[Mailer DEV] Para=${to} | Asunto=${subject}\n${text}`);
      return { delivered: false, devLogged: true };
    }
    await this.transporter.sendMail({ from: this.from, to, subject, text, html });
    return { delivered: true };
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
