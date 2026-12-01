# Mausam Procure AI

Standalone B2B supplier-to-customer discovery and approved email outreach application.

## What is included

- Supplier profiles stored in Firebase Firestore
- Customer/company discovery using Google Programmable Search
- Gemini-based buyer-fit qualification and lead scoring
- Personalized B2B email draft generation
- Editable lead details, recipient, subject and email body
- Individual approval before sending
- Gmail OAuth connection and Gmail API sending
- Dashboard, supplier list, leads, approval centre and settings

## Important: security before public use

This is an MVP starter, **not a hardened multi-user production CRM**. The current API does not yet implement Firebase Authentication or admin authorization. Do not expose it publicly with real supplier/customer data or Gmail sending enabled until you add server-side Firebase ID-token verification and restrict access to named users. Also add rate limits, audit logs, encrypted OAuth token storage/secret management, suppression lists, consent/legal review, bounce handling and monitoring.

The send endpoint does enforce a server-side approval gate: it will not call Gmail unless that specific lead has status `approved`. Approval and sending are separate actions. This is not a substitute for user authentication.

## Requirements

- Node.js 20+
- GitHub account
- Vercel account
- Firebase project with Firestore enabled
- Gemini API key
- Google Programmable Search Engine and Custom Search JSON API credentials
- Google Cloud OAuth 2.0 client with Gmail API enabled

## Run locally

1. Copy `server/.env.example` to `server/.env` and fill in the credentials.
2. In the Google Cloud OAuth client, add this local redirect URI:
   `http://localhost:4000/api/gmail/oauth/callback`
3. From the project root run:

   ```bash
   npm install
   npm run dev
   ```

4. Open `http://localhost:5173`.

## Deploy to Vercel (two projects from one GitHub repository)

This repository is deliberately deployed as **two Vercel projects**: a static React frontend and an Express API. This keeps the frontend and backend independently configurable.

### A. Upload the project to GitHub

1. Create a new **private** GitHub repository named `mausam-procure-ai`.
2. Extract this ZIP on your computer.
3. Open the extracted folder in GitHub Desktop (or upload the files through GitHub).
4. Commit and push all project files to the repository.
5. Do not upload `.env` files, service-account JSON files, API keys or OAuth secrets.

### B. Deploy the backend API first

1. In Vercel choose **Add New → Project** and import the GitHub repository.
2. Set **Root Directory** to `server` (enable the option to include files outside the root directory only if Vercel asks; the server has its own package.json and does not need client files).
3. Framework preset: **Other**. Build command: leave blank. Output directory: leave blank. Install command: `npm install`.
4. Deploy once. Copy the resulting backend URL, for example `https://mausam-procure-ai-api.vercel.app`.
5. In the backend project's **Settings → Environment Variables**, add:

   | Variable | Value |
   |---|---|
   | `GEMINI_API_KEY` | Your Gemini API key |
   | `GOOGLE_SEARCH_API_KEY` | Your Google Custom Search API key |
   | `GOOGLE_SEARCH_ENGINE_ID` | Your Programmable Search Engine ID |
   | `FIREBASE_SERVICE_ACCOUNT_JSON` | Entire Firebase service-account JSON on one line |
   | `GOOGLE_CLIENT_ID` | Google OAuth client ID |
   | `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
   | `GOOGLE_REDIRECT_URI` | `https://YOUR-BACKEND-URL/api/gmail/oauth/callback` |
   | `CLIENT_ORIGIN` | `https://YOUR-FRONTEND-URL` (add after frontend deployment) |
   | `APP_URL` | `https://YOUR-FRONTEND-URL` (add after frontend deployment) |

   Replace the example URLs with your actual Vercel URLs. Add variables to **Production** (and Preview only if you intend to test there). Redeploy after changing environment variables.

### C. Deploy the frontend

1. In Vercel choose **Add New → Project** and import the same GitHub repository again.
2. Set **Root Directory** to `client`.
3. Framework preset: **Vite**. Build command: `npm run build`. Output directory: `dist`. Install command: `npm install`.
4. Add this environment variable before deploying:

   | Variable | Value |
   |---|---|
   | `VITE_API_URL` | Your backend URL, e.g. `https://mausam-procure-ai-api.vercel.app` |

5. Deploy and copy the frontend URL.
6. Return to the backend project's environment variables. Set `CLIENT_ORIGIN` and `APP_URL` to the frontend URL, then redeploy the backend.

### D. Configure Google OAuth for production

In Google Cloud Console → APIs & Services → Credentials → your OAuth 2.0 Web Client:

- Add the backend callback URL as an **Authorized redirect URI**:
  `https://YOUR-BACKEND-URL/api/gmail/oauth/callback`
- Add the frontend URL as an **Authorized JavaScript origin** only if your Google configuration requests it. The OAuth redirect itself is handled by the backend.
- Ensure Gmail API is enabled and the OAuth consent screen is configured for the intended users.

Then open the deployed frontend, go to Settings and choose **Connect Gmail**. Complete Google's consent flow.

### E. Verify the deployment

1. Open `https://YOUR-BACKEND-URL/api/health`. It should return JSON with `ok: true`.
2. Open the frontend URL. The dashboard should load without a network error.
3. Add a test supplier and run discovery.
4. Review the discovered companies; verify recipient email addresses independently.
5. Generate a draft and edit it.
6. Approve the individual email, then use the separate Send action. Never enable unattended sending.

## Google Programmable Search setup

Create a search engine at https://programmablesearchengine.google.com/ and configure it to search the web. Enable the Custom Search JSON API in Google Cloud and copy its API key and Search Engine ID.

## Firebase setup

Create a Firebase project, enable Firestore, create a service account in Project Settings → Service Accounts, and put the complete JSON object into `FIREBASE_SERVICE_ACCOUNT_JSON` as a single-line environment variable. Keep this credential private. Create Firestore rules and restrict service-account access appropriately.

## Gmail setup

Create an OAuth 2.0 **Web application** client, enable Gmail API, and configure the callback URL shown above. The app requests the `gmail.send` scope. The OAuth refresh token is stored in Firestore by this MVP; before public use, move it to encrypted storage or a managed secret store and restrict access.

## Current limitations

- Supplier entry is currently through the form; bulk CSV/Excel import is not included yet.
- Contact emails are not fabricated. If a search result does not explicitly provide an email, add and verify the recipient address yourself before approval.
- Search results and AI fit scores are research suggestions, not confirmation of purchasing intent.
- Authentication, role-based access, detailed audit logging and production compliance controls still need implementation before public business use.
