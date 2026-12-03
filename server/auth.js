'use strict';
const crypto = require('crypto');
const { pool } = require('./db');
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET не задан: сессии сбросятся при перезапуске сервера');
const TTL = 12 * 3600;

const hash = pw => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const verify = (pw, stored) => {
  if (!stored) return false;
  const [salt, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const sign = p => {
  const b = Buffer.from(JSON.stringify({ ...p, exp: Math.floor(Date.now() / 1000) + TTL })).toString('base64url');
  return b + '.' + crypto.createHmac('sha256', SECRET).update(b).digest('base64url');
};
const unsign = t => {
  if (!t) return null;
  const [b, s] = t.split('.');
  if (!b || !s) return null;
  const e = crypto.createHmac('sha256', SECRET).update(b).digest('base64url');
  if (e.length !== s.length || !crypto.timingSafeEqual(Buffer.from(e), Buffer.from(s))) return null;
  try { const p = JSON.parse(Buffer.from(b, 'base64url').toString()); return p.exp > Date.now() / 1000 ? p : null; } catch { return null; }
};
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
const setCookie = (res, token) => res.setHeader('Set-Cookie', `rk_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${token ? TTL : 0}`);
const clientIp = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace('::ffff:', '');

/* ограничение попыток входа: 10 неудач за 15 минут с одного адреса */
const fails = new Map();
const tooMany = ip => { const f = fails.get(ip); return f && f.reset > Date.now() && f.n >= 10; };
const fail = ip => { const f = fails.get(ip); if (!f || f.reset < Date.now()) fails.set(ip, { n: 1, reset: Date.now() + 15 * 60e3 }); else f.n++; };

async function authenticate(req, res, next) {
  const p = unsign(cookies(req).rk_session);
  if (!p) return res.status(401).json({ error: 'Требуется вход' });
  if (p.role !== 'client') {
    try {
      const {rows:[current]}=await pool.query('SELECT full_name,role,active,auth_version FROM users WHERE id=$1',[p.uid]);
      if (!current?.active || current.role!==p.role || current.auth_version!==(p.rev??0)) {
        return res.status(401).json({error:'Сессия истекла. Войдите снова'});
      }
      p.name=current.full_name;
    } catch (error) {
      console.error('Ошибка проверки сессии', error.message);
      return res.status(503).json({error:'Не удалось проверить сессию. Попробуйте позже'});
    }
  }
  req.user = p; req.ip2 = clientIp(req); next();
}
module.exports = { hash, verify, sign, unsign, cookies, setCookie, clientIp, tooMany, fail, authenticate };
