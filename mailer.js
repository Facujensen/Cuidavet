const nodemailer = require('nodemailer');

async function enviarCorreo({ to, subject, text, html }) {
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.RESEND_FROM || 'CuidaVet <onboarding@resend.dev>').trim();

  if (resendKey && to) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: fromEmail,
        to: Array.isArray(to) ? to : [to],
        subject,
        ...(html ? { html } : { text })
      })
    });
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw new Error(`Resend HTTP ${resp.status}: ${errTxt.slice(0, 150)}`);
    }
    return resp.json();
  }

  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
  if (!user || !pass || !to) {
    throw new Error('SMTP_NO_CONFIGURADO');
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass }
  });

  return transporter.sendMail({
    from: `"CuidaVet" <${user}>`,
    to,
    subject,
    ...(html ? { html } : { text })
  });
}

async function enviarRecuperacionPassword({ veterinaria, usuario, emailClinica, nuevaPassword }) {
  const to = (process.env.ADMIN_NOTIFY_EMAIL || process.env.SMTP_USER || '').trim();
  return enviarCorreo({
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
  const to = (process.env.ADMIN_NOTIFY_EMAIL || process.env.SMTP_USER || 'Facundo.jensen92@gmail.com').trim();
  return enviarCorreo({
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

async function enviarBienvenidaVeterinaria({ nombre, nombreVeterinaria, usuario, email, fechaFinPrueba }) {
  const adminTo = (process.env.ADMIN_NOTIFY_EMAIL || process.env.SMTP_USER || '').trim();

  const html = `
    <div style="background:#0a0a0c;color:#f8fafc;font-family:Segoe UI,Arial,sans-serif;padding:28px 18px;">
      <div style="max-width:480px;margin:0 auto;background:#111216;border:1px solid #262932;border-radius:16px;padding:26px;">
        <div style="font-size:20px;font-weight:800;color:#3b82f6;margin-bottom:14px;">CuidaVet</div>
        <h2 style="margin:0 0 12px;font-size:22px;color:#ffffff;">¡Bienvenido a CuidaVet!</h2>
        <p style="margin:0 0 18px;color:#cbd5e1;font-size:15px;line-height:1.5;">
          Hola <strong>${nombre}</strong>,<br><br>
          Creamos <strong>${nombreVeterinaria}</strong> y activamos tu prueba gratis de 15 días, con acceso completo a todo el panel.
        </p>
        <div style="background:#181a20;border:1px solid #2a2d37;border-radius:12px;padding:14px 16px;margin-bottom:16px;display:flex;justify-content:space-between;">
          <span style="color:#94a3b8;font-size:13px;">Prueba gratis hasta</span>
          <strong style="color:#ffffff;font-size:14px;float:right;">${fechaFinPrueba}</strong>
        </div>
        <div style="background:#181a20;border:1px solid #2a2d37;border-radius:12px;padding:14px 16px;margin-bottom:18px;font-size:14px;color:#e2e8f0;line-height:1.7;">
          <div>✓ Cargar o vender tus productos con stock.</div>
          <div>✓ Registrar tus pacientes, historias clínicas y turnos.</div>
          <div>✓ Emitir comprobantes y cerrar tu caja diaria.</div>
        </div>
        <div style="font-size:13px;color:#94a3b8;">
          Tu usuario de acceso: <strong style="color:#fff;">${usuario}</strong><br>
          Ingresá desde <a href="https://cuidavet.app" style="color:#60a5fa;">cuidavet.app</a>
        </div>
      </div>
    </div>
  `;

  if (email) {
    await enviarCorreo({
      to: email,
      subject: `¡Bienvenido a CuidaVet! — ${nombreVeterinaria}`,
      html
    });
  }

  if (adminTo) {
    await enviarCorreo({
      to: adminTo,
      subject: `Nueva veterinaria auto-registrada: ${nombreVeterinaria}`,
      text: `Se registró una nueva veterinaria desde la web:\nVeterinaria: ${nombreVeterinaria}\nTitular: ${nombre}\nUsuario: ${usuario}\nEmail: ${email}\nPrueba gratis hasta: ${fechaFinPrueba}`
    }).catch(() => {});
  }
}

module.exports = { enviarRecuperacionPassword, enviarConsultaComercial, enviarBienvenidaVeterinaria };
