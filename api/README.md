# API de autenticación

La app móvil llama a esta API. La API conecta con PostgreSQL y guarda correos y hashes de contraseña. La app nunca recibe `DATABASE_URL` ni la clave de firma.

## Ejecutar localmente

1. Copia `.env.example` como `.env` y coloca una base PostgreSQL local en `DATABASE_URL` y una clave aleatoria de al menos 32 caracteres en `JWT_SECRET`.
2. Ejecuta `npm install` y `npm start` dentro de `api`.
3. El servicio responde en `http://localhost:3000`; en el emulador Android la dirección del equipo suele ser `http://10.0.2.2:3000`.

## Publicar en Render

El archivo `render.yaml` de la raíz define la API y una base Render Postgres. En Render crea un Blueprint desde el repositorio y revisa los recursos antes de confirmarlos. `DATABASE_URL` se conecta internamente a PostgreSQL y Render genera `JWT_SECRET`.

La configuración usa los planes gratuitos de Render para esta práctica. Render indica que la base Postgres gratuita caduca a los 30 días; exporta tus datos o cambia a un plan pagado antes de la fecha de expiración si necesitas conservarlos. Los planes pagados pueden generar cargos; no se debe elegir uno sin revisar el precio en Render.

Cuando Render cree el servicio, revisa el dominio público y actualiza `API_BASE_URL` en `src/authApi.ts` si el dominio no coincide con `https://gestor-residencias-profesionales-api.onrender.com`.

## Rutas

- `POST /api/auth/register` recibe `{ "email": "...", "password": "..." }`.
- `POST /api/auth/login` recibe el mismo formato.
- `GET /api/auth/me` acepta `Authorization: Bearer <token>`.
- `GET /health` comprueba que la API está disponible.
