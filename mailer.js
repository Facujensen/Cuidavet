const nodemailer = require('nodemailer');

async function enviarRecuperacionPassword({ veterinaria, usuario, emailClinica, nuevaPassword }) {
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
  const to = (process.env.ADMIN_NOTIFY_EMAIL || user).trim();

  if (!user || !pass || !to) {
    throw new Error('SMTP_USER / SMTP_PASS no configurados.');
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass }
  });

  return transporter.sendMail({
    from: `"CuidaVet" <${user}>`,
    to,
    subject: `Recuperación de contraseña — ${veterinaria} (${usuario})`,
    text: [
      'Se solicitó recuperación de contraseña en CuidaVet.',
      `Veterinaria: ${veterinaria}`,
      `Usuario: ${usuario}`,
      `Email registrado de la clínica: ${emailClinica || 'No cargado'}`,
      nuevaPassword ? `Nueva contraseña asignada: ${nuevaPassword}` : ''
    ].filter(Boolean).join('\n')
  });
}

async function enviarConsultaComercial({ nombre, contacto, mensaje }) {
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
  const to = (process.env.ADMIN_NOTIFY_EMAIL || user || 'Facundo.jensen92@gmail.com').trim();

  if (!user || !pass) {
    throw new Error('SMTP_NO_CONFIGURADO');
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass }
  });

  return transporter.sendMail({
    from: `"CuidaVet Web" <${user}>`,
    to,
    subject: `Nueva consulta comercial CuidaVet — ${nombre}`,
    text: [
      'Nueva consulta desde la pantalla de inicio de CuidaVet:',
      `Nombre / Veterinaria: ${nombre}`,
      `Email / Teléfono de contacto: ${contacto}`,
      '',
      'Mensaje:',
      mensaje
    ].join('\n')
  });
}

module.exports = { enviarRecuperacionPassword, enviarConsultaComercial };
