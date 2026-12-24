# LOFA Students Association Election Management System

## Local setup

1. Install dependencies:
   ```bash
   npm install
   npm --prefix client install
   ```
2. Start PostgreSQL or leave `DATABASE_URL` unset to use development memory mode.
3. Start backend: `npm run dev`
4. Start frontend: `npm --prefix client run dev`
5. Open `http://localhost:5173`

Development administrator login:
- Email: `admin@lofa.org`
- Password: `Admin@123`

Change this password in production.

## Render

Use the repository root and deploy `render.yaml`.
- Render runs `npm install && npm run build`
- Render starts `npm start`
- `DATABASE_URL`, PostgreSQL, SSL and `JWT_SECRET` are configured from the blueprint
- Set `NODE_ENV=production`

## Vercel

The React build settings are:
- Framework preset: Vite
- Root directory: `client`
- Build command: `npm run build`
- Output directory: `dist`
- Install command: `npm install`

Set `VITE_API_URL` to the Render backend URL. The backend WebSocket origin must allow the Vercel domain.
