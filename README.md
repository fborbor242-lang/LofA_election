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

Only administrators can sign in. Create an election by name, then schedule member registration, candidate registration, and voting for that election. Each stage opens and closes automatically in Rwanda time (`Africa/Kigali`). The next stage can be scheduled after the prior stage closes. Saving a voting schedule sets that election's voting window; no separate finalization action is needed. Schedule extensions update the selected election's deadline and are recorded in the audit history.

Members register during the selected election's registration period, then use their registered email, Membership ID and date of birth to apply as a candidate or vote. Applications and ballots are tied to the selected election. Candidate applications can include a party name, party logo and candidate photo; images are shown publicly only after approval. Candidate supporting documents are stored with application state for authenticated downloads. Election records can be exported as CSV or opened as print-ready reports, and certified results can be republished after being unpublished.

On the next deployment with an existing persisted application snapshot, a one-time migration clears application records, election schedules, voting activity, contacts, notifications and audit entries while preserving administrator accounts and reusable position definitions. The migration records its version in the persisted snapshot so it does not repeat on later restarts.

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
