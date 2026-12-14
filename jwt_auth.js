const crypto = require('crypto');
const jwt = require('jsonwebtoken');

let runtimeSecret = process.env.JWT_SECRET;
if (!runtimeSecret) {
  if (process.env.NODE_ENV === 'production') {
    console.warn('AVISO: JWT_SECRET no está configurado; se usará una clave temporal por proceso.');
    runtimeSecret = crypto.randomBytes(32).toString('hex');
  } else {
    runtimeSecret = 'cuidavet_dev_local_secret_no_usar_en_prod';
  }
}

function firmarToken(payload, expiresIn = '12h') {
  return jwt.sign(payload, runtimeSecret, { expiresIn });
}

function extraerBearer(req) {
  const h = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (!h || typeof h !== 'string') return null;
  const parts = h.trim().split(/\s+/);
  if (parts.length !== 2 || !/^bearer$/i.test(parts[0])) return null;
  return parts[1].trim();
}

function verificarToken(token) {
  if (!token) return null;
  try {
    return jwt.verify(token, runtimeSecret);
  } catch (_) {
    return null;
  }
}

function requerirAuth(rolesPermitidos) {
  return (req, res, next) => {
    const token = extraerBearer(req);
    const user = verificarToken(token);
    if (!user) {
      return res.status(401).json({ error: 'Sesión inválida o expirada. Volvé a iniciar sesión.' });
    }
    if (Array.isArray(rolesPermitidos) && rolesPermitidos.length > 0) {
      if (!rolesPermitidos.includes(user.rol)) {
        return res.status(403).json({ error: 'Permisos insuficientes para esta operación.' });
      }
    }
    req.authUser = user;
    next();
  };
}

module.exports = { firmarToken, extraerBearer, verificarToken, requerirAuth };
