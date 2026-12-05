require('dotenv').config();

const { createServer } = require('node:http');
const { promisify } = require('node:util');
const {
  createHmac,
  randomBytes,
  scrypt: scryptCallback,
  timingSafeEqual,
} = require('node:crypto');
const { Pool } = require('pg');

const scrypt = promisify(scryptCallback);
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
const TOKEN_LIFETIME_SECONDS = 60 * 60 * 8;
const MAX_BODY_BYTES = 8 * 1024;
const ATTEMPT_WINDOW_MS = 60 * 1000;
const MAX_ATTEMPTS_PER_WINDOW = 10;
const attemptsByIp = new Map();

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET debe tener al menos 32 caracteres.');
}
if (!DATABASE_URL) {
  throw new Error('Falta configurar DATABASE_URL.');
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: false }
    : undefined,
  max: 5,
  connectionTimeoutMillis: 10000,
});

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      const error = new Error('La solicitud es demasiado grande.');
      error.statusCode = 413;
      throw error;
    }
  }
  try {
    return JSON.parse(body || '{}');
  } catch {
    const error = new Error('El formato de la solicitud no es válido.');
    error.statusCode = 400;
    throw error;
  }
}

function normalizeCredentials(body) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    const error = new Error('Escribe un correo electrónico válido.');
    error.statusCode = 400;
    throw error;
  }
  if (password.length < 8 || password.length > 128) {
    const error = new Error('La contraseña debe tener entre 8 y 128 caracteres.');
    error.statusCode = 400;
    throw error;
  }
  return { email, password };
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derivedKey = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${derivedKey.toString('hex')}`;
}

async function verifyPassword(password, storedValue) {
  const [algorithm, saltHex, keyHex] = storedValue.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !keyHex) return false;
  const expectedKey = Buffer.from(keyHex, 'hex');
  const actualKey = await scrypt(password, Buffer.from(saltHex, 'hex'), expectedKey.length, {
    N: 16384,
    r: 8,
    p: 1,
  });
  return timingSafeEqual(expectedKey, actualKey);
}

function createToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: String(user.id),
    email: user.email,
    iat: now,
    exp: now + TOKEN_LIFETIME_SECONDS,
  })).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signature = createHmac('sha256', JWT_SECRET).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

function readToken(request) {
  const authorization = request.headers.authorization || '';
  const [scheme, token] = authorization.split(' ');
  if (scheme !== 'Bearer' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const signingInput = `${parts[0]}.${parts[1]}`;
  const expected = createHmac('sha256', JWT_SECRET).update(signingInput).digest();
  let actual;
  try {
    actual = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (typeof payload.sub !== 'string' || typeof payload.exp !== 'number' || payload.exp <= Date.now() / 1000) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function isRateLimited(ip) {
  const now = Date.now();
  const current = attemptsByIp.get(ip);
  if (!current || now - current.startedAt > ATTEMPT_WINDOW_MS) {
    attemptsByIp.set(ip, { startedAt: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > MAX_ATTEMPTS_PER_WINDOW;
}

async function register(request, response) {
  const credentials = normalizeCredentials(await readJson(request));
  const passwordHash = await hashPassword(credentials.password);
  try {
    const result = await pool.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at',
      [credentials.email, passwordHash],
    );
    const user = result.rows[0];
    return sendJson(response, 201, { token: createToken(user), user: { id: user.id, email: user.email } });
  } catch (error) {
    if (error.code === '23505') {
      return sendJson(response, 409, { error: 'Ese correo ya tiene una cuenta. Inicia sesión.' });
    }
    throw error;
  }
}

async function login(request, response) {
  const credentials = normalizeCredentials(await readJson(request));
  const result = await pool.query(
    'SELECT id, email, password_hash FROM users WHERE email = $1 LIMIT 1',
    [credentials.email],
  );
  const user = result.rows[0];
  const validPassword = user
    ? await verifyPassword(credentials.password, user.password_hash)
    : false;
  if (!user || !validPassword) {
    return sendJson(response, 401, { error: 'Correo o contraseña incorrectos.' });
  }
  return sendJson(response, 200, {
    token: createToken(user),
    user: { id: user.id, email: user.email },
  });
}

async function start() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      email VARCHAR(254) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (request.method === 'GET' && url.pathname === '/health') {
      return sendJson(response, 200, { status: 'ok' });
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      return response.end();
    }
    if (request.method === 'POST' && ['/api/auth/register', '/api/auth/login'].includes(url.pathname)) {
      if (isRateLimited(request.socket.remoteAddress || 'unknown')) {
        return sendJson(response, 429, { error: 'Demasiados intentos. Espera un minuto y vuelve a probar.' });
      }
      try {
        if (url.pathname === '/api/auth/register') return await register(request, response);
        return await login(request, response);
      } catch (error) {
        if (error.statusCode) return sendJson(response, error.statusCode, { error: error.message });
        console.error('Error de autenticación:', error.code || 'unknown');
        return sendJson(response, 500, { error: 'No se pudo completar la solicitud. Intenta de nuevo.' });
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/me') {
      const token = readToken(request);
      if (!token) return sendJson(response, 401, { error: 'La sesión venció. Inicia sesión otra vez.' });
      return sendJson(response, 200, { user: { id: token.sub, email: token.email } });
    }
    return sendJson(response, 404, { error: 'Ruta no encontrada.' });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`API lista en el puerto ${PORT}`);
  });

  const shutdown = () => {
    server.close(() => pool.end().finally(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch(error => {
  console.error('No se pudo iniciar el servicio:', error.code || error.message);
  process.exit(1);
});
