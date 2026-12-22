/**
 * Optional SMTP email helper. Sends notification emails only when SMTP settings
 * are explicitly configured via environment variables and nodemailer is available.
 */
const isEmailConfigured = () =>
  Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);

const sendNotificationEmail = async ({ to, subject, text, html }) => {
  if (!to || !isEmailConfigured()) {
    return { sent: false, skipped: true };
  }

  let nodemailer;
  try {
    nodemailer = require('nodemailer');
  } catch {
    return { sent: false, skipped: true, reason: 'nodemailer not installed' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });

    await transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject,
      text,
      html,
    });
    return { sent: true };
  } catch (err) {
    console.error('Notification email send failed:', err.message);
    return { sent: false, error: err.message };
  }
};

module.exports = {
  isEmailConfigured,
  sendNotificationEmail,
};
