import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { google } from "googleapis";
import admin from "firebase-admin";

dotenv.config();
const app = express();
const allowedOrigins = (process.env.CLIENT_ORIGIN || "http://localhost:5173")
  .split(",").map(value => value.trim()).filter(Boolean);
app.use(cors({
  origin(origin, callback) {
    // Permit server-to-server/health checks with no Origin header.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS."));
  }
}));
app.use(express.json({ limit: "2mb" }));

let db = null;
try {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    db = admin.firestore();
  }
} catch (e) {
  console.error("Firebase initialization failed:", e.message);
}

const genAI = process.env.GEMINI_API_KEY ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY) : null;
const leadsCollection = () => {
  if (!db) throw new Error("Firebase is not configured. Add FIREBASE_SERVICE_ACCOUNT_JSON to server/.env.");
  return db.collection("procure_ai_leads");
};
const suppliersCollection = () => {
  if (!db) throw new Error("Firebase is not configured. Add FIREBASE_SERVICE_ACCOUNT_JSON to server/.env.");
  return db.collection("procure_ai_suppliers");
};

function oauthClient() {
  const client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
  return client;
}
async function getGmailAuth() {
  if (!db) throw new Error("Firebase is not configured.");
  const snap = await db.collection("procure_ai_settings").doc("gmail_oauth").get();
  if (!snap.exists) throw new Error("Gmail is not connected. Connect Gmail in Settings first.");
  const auth = oauthClient();
  auth.setCredentials(snap.data().tokens);
  return auth;
}
async function requireGemini() {
  if (!genAI) throw new Error("Gemini is not configured. Add GEMINI_API_KEY to server/.env.");
  return genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
}

app.get("/api/health", (_req, res) => res.json({
  ok: true,
  firebaseConfigured: !!db,
  geminiConfigured: !!genAI,
  searchConfigured: !!(process.env.GOOGLE_SEARCH_API_KEY && process.env.GOOGLE_SEARCH_ENGINE_ID)
}));

app.get("/api/suppliers", async (_req, res) => {
  try {
    const snap = await suppliersCollection().orderBy("createdAt", "desc").get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/suppliers", async (req, res) => {
  try {
    const data = { ...req.body, createdAt: admin.firestore.FieldValue.serverTimestamp() };
    delete data.id;
    const ref = await suppliersCollection().add(data);
    res.json({ id: ref.id, ...req.body });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete("/api/suppliers/:id", async (req, res) => {
  try { await suppliersCollection().doc(req.params.id).delete(); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/leads", async (_req, res) => {
  try {
    const snap = await leadsCollection().orderBy("createdAt", "desc").get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.patch("/api/leads/:id", async (req, res) => {
  try {
    const allowed = ["status", "score", "reason", "contactName", "contactTitle", "email", "website", "country", "company", "supplierId", "supplierName", "subject", "body", "sourceUrl"];
    const update = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    await leadsCollection().doc(req.params.id).update({ ...update, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/discover", async (req, res) => {
  try {
    const { supplier } = req.body;
    if (!supplier?.name || !supplier?.products) return res.status(400).json({ error: "Supplier name and products are required." });
    if (!process.env.GOOGLE_SEARCH_API_KEY || !process.env.GOOGLE_SEARCH_ENGINE_ID) {
      return res.status(400).json({ error: "Company discovery requires Google Programmable Search API key and Search Engine ID. Configure them in server/.env." });
    }
    const query = `${supplier.products} manufacturer buyer procurement sourcing company ${supplier.targetMarkets || "India Europe"}`;
    const url = new URL("https://www.googleapis.com/customsearch/v1");
    url.search = new URLSearchParams({ key: process.env.GOOGLE_SEARCH_API_KEY, cx: process.env.GOOGLE_SEARCH_ENGINE_ID, q: query, num: "10" });
    const searchResp = await fetch(url);
    const searchData = await searchResp.json();
    if (!searchResp.ok) throw new Error(searchData.error?.message || "Search API failed.");
    const results = (searchData.items || []).map(x => ({ title: x.title, link: x.link, snippet: x.snippet || "" }));
    const model = await requireGemini();
    const prompt = `You are a B2B industrial market research analyst. Supplier profile:\n${JSON.stringify(supplier)}\nSearch results:\n${JSON.stringify(results)}\nIdentify only companies that plausibly BUY, specify, distribute, or integrate these products. Do not treat other manufacturers of the same product as buyers unless they plausibly procure it. Never invent contact names or email addresses. Return strict JSON array, each object fields: company, country, website, sourceUrl, buyerFitReason, likelyIndustry, suggestedContactTitle, email (only if explicitly present in result, else empty), score (0-100). Include up to 10. Mark uncertainty in buyerFitReason.`;
    const out = await model.generateContent(prompt);
    const raw = out.response.text().replace(/```json|```/g, "").trim();
    const candidates = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
    const batch = db ? db.batch() : null;
    const saved = [];
    for (const c of candidates) {
      const lead = {
        ...c, supplierId: supplier.id || "", supplierName: supplier.name,
        status: "research", subject: "", body: "",
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };
      if (batch) {
        const ref = leadsCollection().doc();
        batch.set(ref, lead);
        saved.push({ id: ref.id, ...lead, createdAt: new Date().toISOString() });
      } else saved.push({ ...lead, id: crypto.randomUUID() });
    }
    if (batch) await batch.commit();
    res.json({ count: saved.length, leads: saved, searchQuery: query });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/draft", async (req, res) => {
  try {
    const { lead, supplier, tone = "professional" } = req.body;
    const model = await requireGemini();
    const prompt = `Write a concise, personalized B2B introductory email. Tone: ${tone}. Supplier:\n${JSON.stringify(supplier)}\nProspective customer:\n${JSON.stringify(lead)}\nRules: Do not claim an existing relationship, confirmed demand, certifications, capacity, or capabilities unless present in supplier data. Refer to the prospect's business only where supported by the research. Ask whether they would be open to reviewing the supplier profile/catalogue or discussing sourcing requirements. Avoid fake attachments and fake names. Return strict JSON {"subject":"...","body":"..."}; body should not include a made-up sender signature.`;
    const out = await model.generateContent(prompt);
    const raw = out.response.text().replace(/```json|```/g, "").trim();
    const draft = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    await leadsCollection().doc(lead.id).update({ ...draft, status: "pending_approval", updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    res.json(draft);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/leads/:id/approve", async (req, res) => {
  try {
    const ref = leadsCollection().doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Lead not found." });
    const lead = snap.data();
    if (!lead.subject || !lead.body) return res.status(400).json({ error: "Draft subject and body are required." });
    if (!lead.email) return res.status(400).json({ error: "No verified recipient email is recorded. Add and verify an email before approval." });
    await ref.update({ status: "approved", approvedAt: admin.firestore.FieldValue.serverTimestamp() });
    res.json({ ok: true, status: "approved" });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

function encodeMessage(to, subject, body) {
  const lines = [`To: ${to}`, `Subject: ${subject}`, "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "", body];
  return Buffer.from(lines.join("\r\n")).toString("base64url");
}
app.post("/api/leads/:id/send", async (req, res) => {
  try {
    const ref = leadsCollection().doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Lead not found." });
    const lead = snap.data();
    // Server-side approval gate: the Gmail API is unreachable until this exact lead is approved.
    if (lead.status !== "approved") return res.status(403).json({ error: "Sending blocked: this email has not been explicitly approved." });
    if (!lead.email || !lead.subject || !lead.body) return res.status(400).json({ error: "Recipient, subject and body are required." });
    const auth = await getGmailAuth();
    const gmail = google.gmail({ version: "v1", auth });
    const result = await gmail.users.messages.send({ userId: "me", requestBody: { raw: encodeMessage(lead.email, lead.subject, lead.body) } });
    await ref.update({ status: "sent", sentAt: admin.firestore.FieldValue.serverTimestamp(), gmailMessageId: result.data.id });
    res.json({ ok: true, messageId: result.data.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/gmail/connect", (_req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) throw new Error("Google OAuth credentials are missing.");
    const auth = oauthClient();
    const url = auth.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: ["https://www.googleapis.com/auth/gmail.send"] });
    res.redirect(url);
  } catch (e) { res.status(500).send(e.message); }
});
app.get("/api/gmail/oauth/callback", async (req, res) => {
  try {
    const { tokens } = await oauthClient().getToken(req.query.code);
    if (!db) throw new Error("Firebase must be configured before saving Gmail credentials.");
    await db.collection("procure_ai_settings").doc("gmail_oauth").set({ tokens, connectedAt: admin.firestore.FieldValue.serverTimestamp() });
    res.redirect(`${process.env.APP_URL || "http://localhost:5173"}?gmail=connected`);
  } catch (e) { res.status(500).send(`Gmail connection failed: ${e.message}`); }
});
app.get("/api/gmail/status", async (_req, res) => {
  try {
    if (!db) return res.json({ connected: false });
    const snap = await db.collection("procure_ai_settings").doc("gmail_oauth").get();
    res.json({ connected: snap.exists });
  } catch (e) { res.json({ connected: false }); }
});

// Vercel imports this Express app as a serverless function.
// Keep a local listener only for development outside Vercel.
if (!process.env.VERCEL) {
  app.listen(process.env.PORT || 4000, () =>
    console.log(`Mausam Procure AI API running on port ${process.env.PORT || 4000}`)
  );
}

export default app;
