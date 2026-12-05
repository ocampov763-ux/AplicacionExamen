const API_BASE_URL = 'https://gestor-residencias-profesionales-api.onrender.com';

export type AuthMode = 'login' | 'register';

export type AuthResult = {
  token: string;
  user: {
    id: number | string;
    email: string;
  };
};

export async function authenticate(
  mode: AuthMode,
  email: string,
  password: string,
): Promise<AuthResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/auth/${mode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
    });
  } catch {
    throw new Error('No se pudo conectar con el servidor. Revisa tu conexión e intenta otra vez.');
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || 'No se pudo iniciar sesión. Intenta otra vez.');
  }
  return payload as AuthResult;
}
