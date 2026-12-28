# LOFA Students Association Election Management System

## Project structure

```text
frontend/   React + Vite user interface
backend/    Node.js + Express + PostgreSQL API
render.yaml Render deployment blueprint
vercel.json Vercel deployment configuration
```

## Local setup

1. Install dependencies:
   ```bash
   npm install
   npm --prefix backend install
   npm --prefix frontend install
   ```
2. Start PostgreSQL or leave `DATABASE_URL` unset to use development memory mode.
3. Start both apps: `npm run dev`
5. Open `http://localhost:5173`

Development administrator login:
- Email: `admin@lofa.org`
- Password: `Admin@123`

Only administrators can sign in. Members register during the administrator-scheduled registration period, then use their registered email, Membership ID and date of birth to apply as a candidate or vote. The public candidate identity form is shown only while candidate registration is open, and applications can be tracked by their generated application ID. Candidate applications can include a party name, party logo and candidate photo; images are shown publicly only after approval. Candidate supporting documents are stored with application state for authenticated downloads. Election records can be exported as CSV or opened as print-ready reports, and certified results can be republished after being unpublished. Schedule dates and times use Rwanda time (`Africa/Kigali`).

Change the development password in production.

## Render

Use the repository root and deploy `render.yaml`.
- Render installs locked dependencies in `frontend/` and `backend/`
- Render starts `npm --prefix backend start`
- `DATABASE_URL`, PostgreSQL, SSL and `JWT_SECRET` are configured from the blueprint
- Set `NODE_ENV=production`

## Vercel

The React build settings are:
- Framework preset: Vite
- Root directory: `frontend`
- Build command: `npm run build`
- Output directory: `dist`
- Install command: `npm install`

The frontend uses same-origin `/api` requests, which `frontend/vercel.json` rewrites to the Render backend. Leave `VITE_API_URL` unset on Vercel. The backend WebSocket origin must allow the Vercel domain.
