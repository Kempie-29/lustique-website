/**
 * lux-broker — the only place the app secrets live.
 *
 * Consumers hold a low-value bearer token; the Worker adds the Supabase service
 * key, pins the `lux` schema, and forwards only the handful of calls each
 * consumer's *scope* allows. Anything not on the allow-list is a 404/403 — a
 * leaked token can only do the tiny set of things its scopes name.
 *
 * Auth:    Authorization: Bearer <consumer token>
 * Secrets: BROKER_CONSUMERS   JSON: { "<sha256(token)>": { name, scopes[] } }
 *          SUPABASE_SERVICE_ROLE_KEY
 * Vars:    SUPABASE_URL
 *
 * Scope `supabase.agent`:
 *    POST /rpc/snapshot                      -> lux.snapshot()
 *    POST /rpc/revenue_summary {p_from,p_to} -> lux.revenue_summary()
 *    GET  /notifications/since?hours=N       -> [{ title }] for the dedupe check
 *    POST /notifications  {title,body,severity}  -> queued for the Aria screen
 *    POST /reflections    {week_start,critique,proposal} -> agent_reflections
 *
 * Scope `tools` (the VPS lane over a Cloudflare Tunnel + Access service token):
 *    GET  /search?q=…            -> SearXNG /search?format=json (query scrubbed)
 *    POST /render/content|pdf    -> Browserless
 *    POST /ollama/chat, GET /ollama/tags -> Ollama (nothing else)
 *
 * Scope `email`:
 *    POST /email/send {to,subject,body}  -> Brevo transactional email (key in Secrets Store)
 *
 * Scope `llm` (OpenAI-compatible passthrough; the provider key stays here):
 *    POST /llm/deepseek/chat/completions
 *    GET  /llm/deepseek/models
 *
 * Any valid token:
 *    GET  /whoami                            -> { name, scopes }
 * Scope `admin`:
 *    GET  /debug/supa                        -> two Supabase probes
 * Public:
 *    GET  /health                            -> { ok: true }
 *
 * Bindings: SUPABASE_URL (plain), SUPABASE_SERVICE_ROLE_KEY (secret),
 *           BROKER_CONSUMERS (secret), DEEPSEEK_API_KEY (Secrets Store binding
 *           `lux_deepseek_default`, scopes ai_gateway + workers).
 */

const RPC_ALLOW = new Set([
  // reads the schedules use
  "snapshot",
  "revenue_summary",
  // the research worker (P8): claim a job, save its brief + sources, close it
  "claim_jobs",
  "finish_job",
  "save_research",
  // the owner's standing rules, for Aria's system prompt (P8)
  "active_preferences",
  // the outbox worker (P7): claim approved mail, mark it sent, or back it off
  "claim_outbox",
  "mark_outbox_sent",
  "fail_outbox",
]);

const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const PHONE_RE = /(?:\+?27|0)[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{4}/g;
const SEVERITIES = new Set(["info", "attention", "urgent"]);

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (e) {
      return json({ error: "worker_exception", message: String((e && e.stack) || e) }, 500);
    }
  },
};

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function identify(request, env) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !env.BROKER_CONSUMERS) return null;
  let table;
  try {
    table = JSON.parse(env.BROKER_CONSUMERS);
  } catch {
    return null;
  }
  const hit = table[await sha256Hex(token)];
  if (!hit) return null;
  if (hit.expires && Date.parse(hit.expires) < Date.now()) return null;
  return { name: hit.name || "unknown", scopes: Array.isArray(hit.scopes) ? hit.scopes : [] };
}

async function handle(request, env) {
  {
    const url = new URL(request.url);

    if (url.pathname === "/health") return json({ ok: true });

    // POST /invoices/pdf — admin only, authorised by the caller's Supabase JWT
    // (not a broker token: this one is called by the dashboard). The dashboard
    // posts its own invoice HTML; the Worker renders it with Browserless, stores
    // the PDF in lux-media and stamps pdf_url on the invoice.
    if (url.pathname === "/invoices/pdf" && request.method === "POST") {
      const pdf = await invoicePdf(request, env);
      return pdf;
    }

    const who = await identify(request, env);
    if (!who) return json({ error: "unauthorized" }, 401);
    const may = (scope) => who.scopes.includes(scope);

    if (url.pathname === "/whoami") return json(who);

    if (url.pathname === "/debug/supa") {
      if (!may("admin")) return json({ error: "forbidden", need: "admin" }, 403);
      const probes = [];
      for (const path of ["/rest/v1/", "/rest/v1/rpc/snapshot"]) {
        const res = await fetch(`${env.SUPABASE_URL}${path}`, {
          method: path.endsWith("snapshot") ? "POST" : "GET",
          headers: {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
            "Content-Profile": "lux",
            "Accept-Profile": "lux",
            "Content-Type": "application/json",
          },
          body: path.endsWith("snapshot") ? "{}" : undefined,
        });
        probes.push({ path, status: res.status, head: (await res.text()).slice(0, 120) });
      }
      return json({ probes });
    }

    // POST /llm/deepseek/* — OpenAI-compatible passthrough. The provider key is a
    // Secrets Store binding, so it never travels with a request or lands in n8n.
    if (url.pathname.startsWith("/llm/deepseek/")) {
      if (!may("llm")) return json({ error: "forbidden", need: "llm" }, 403);
      const sub = url.pathname.slice("/llm/deepseek".length);
      const allowed =
        (request.method === "POST" && sub === "/chat/completions") ||
        (request.method === "GET" && sub === "/models");
      if (!allowed) return json({ error: "not_allowed", path: sub }, 403);
      const providerKey = await env.DEEPSEEK_API_KEY.get();
      const res = await fetch(`https://api.deepseek.com${sub}`, {
        method: request.method,
        headers: {
          Authorization: `Bearer ${providerKey}`,
          "Content-Type": "application/json",
        },
        body: request.method === "GET" ? undefined : await request.text(),
      });
      const ctype = res.headers.get("content-type") || "application/json";
      // A plain JSON completion carries `usage` — log its tokens for the Aria
      // screen before handing the body back. SSE passes straight through.
      if (request.method === "POST" && sub === "/chat/completions" && ctype.includes("application/json")) {
        const text = await res.text();
        if (res.ok) await logUsage(env, text);
        return new Response(text, {
          status: res.status,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
      return new Response(res.body, {
        status: res.status,
        headers: {
          "Content-Type": ctype,
          "Cache-Control": "no-store",
        },
      });
    }

    // Scope `tools` — the VPS lane over a Cloudflare Tunnel (SearXNG, Browserless,
    // Ollama). Only these five shapes are forwarded; the Access service token
    // never leaves the Worker.
    if (
      url.pathname === "/search" ||
      url.pathname.startsWith("/render/") ||
      url.pathname.startsWith("/ollama/")
    ) {
      if (!may("tools")) return json({ error: "forbidden", need: "tools" }, 403);
      return await toolsLane(request, url, env);
    }

    // Scope `email` — the outbox worker sends approved mail through Brevo.
    // The Brevo key is a Secrets Store binding; the sender is EMAIL_FROM.
    if (url.pathname === "/email/send" && request.method === "POST") {
      if (!may("email")) return json({ error: "forbidden", need: "email" }, 403);
      return await sendEmail(request, env);
    }

    // Everything below is the agent lane.
    if (!may("supabase.agent")) return json({ error: "forbidden", need: "supabase.agent" }, 403);

    const supabase = (path, init = {}) =>
      fetch(`${env.SUPABASE_URL}${path}`, {
        ...init,
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          "Content-Profile": "lux",
          "Accept-Profile": "lux",
          "Content-Type": "application/json",
          ...(init.headers || {}),
        },
      });

    // POST /rpc/:fn — the two read-only RPCs the schedules need.
    if (request.method === "POST" && url.pathname.startsWith("/rpc/")) {
      const fn = url.pathname.slice("/rpc/".length);
      if (!RPC_ALLOW.has(fn)) return json({ error: "not_allowed", fn }, 403);
      const body = await request.text();
      const res = await supabase(`/rest/v1/rpc/${fn}`, { method: "POST", body: body || "{}" });
      return relay(res);
    }

    // GET /notifications/since?hours=N&limit=M — titles only, for dedupe.
    if (request.method === "GET" && url.pathname === "/notifications/since") {
      const hours = clamp(url.searchParams.get("hours"), 24, 1, 24 * 30);
      const limit = clamp(url.searchParams.get("limit"), 200, 1, 1000);
      const since = new Date(Date.now() - hours * 3600_000).toISOString();
      const res = await supabase(
        `/rest/v1/agent_notifications?select=title&created_at=gte.${since}&limit=${limit}`,
      );
      return relay(res);
    }

    // POST /notifications — what the Aria screen shows under "For your attention".
    if (request.method === "POST" && url.pathname === "/notifications") {
      const input = await request.json().catch(() => null);
      const rows = (Array.isArray(input) ? input : [input])
        .filter(Boolean)
        .map((r) => ({
          title: String(r.title || "").trim().slice(0, 200),
          body: r.body == null ? null : String(r.body).slice(0, 4000),
          severity: SEVERITIES.has(r.severity) ? r.severity : "info",
        }));
      if (!rows.length || rows.some((r) => !r.title)) {
        return json({ error: "title_required" }, 400);
      }
      const res = await supabase("/rest/v1/agent_notifications", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(rows),
      });
      if (!res.ok) return relay(res);
      return json({ ok: true, inserted: rows.length }, 201);
    }

    // POST /reflections — the weekly reflection (proposal only).
    if (request.method === "POST" && url.pathname === "/reflections") {
      const r = await request.json().catch(() => null);
      if (!r || !r.week_start) return json({ error: "week_start_required" }, 400);
      const row = {
        week_start: String(r.week_start).slice(0, 10),
        critique: r.critique == null ? null : String(r.critique).slice(0, 8000),
        proposal: r.proposal ?? null,
      };
      const res = await supabase("/rest/v1/agent_reflections", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(row),
      });
      if (!res.ok) return relay(res);
      return json({ ok: true }, 201);
    }

    return json({ error: "not_found" }, 404);
  }
}

function scrubQuery(raw) {
  return String(raw || "")
    .replace(EMAIL_RE, " ")
    .replace(PHONE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// The VPS lane. Everything is fetched with the Access service token; a search
// query is scrubbed of e-mail / SA phone patterns as a backstop and only its
// hash is logged.
async function toolsLane(request, url, env) {
  const access = {
    "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID || "",
    "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET || "",
  };

  if (url.pathname === "/search") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const q = scrubQuery(url.searchParams.get("q"));
    if (!q) return json({ error: "q_required" }, 400);
    console.log(JSON.stringify({ evt: "search", q: await sha256Hex(q), chars: q.length }));
    const res = await fetch(`${env.TOOLS_SEARCH_URL}/search?q=${encodeURIComponent(q)}&format=json`, {
      headers: { ...access, Accept: "application/json" },
    });
    return relay(res);
  }

  if (url.pathname.startsWith("/render/")) {
    const sub = url.pathname.slice("/render".length);
    if (request.method !== "POST" || (sub !== "/content" && sub !== "/pdf")) {
      return json({ error: "not_allowed", path: sub }, 403);
    }
    const res = await fetch(`${env.TOOLS_RENDER_URL}${sub}?token=${encodeURIComponent(env.TOOLS_RENDER_TOKEN || "")}`, {
      method: "POST",
      headers: { ...access, "Content-Type": "application/json" },
      body: await request.text(),
    });
    return new Response(res.body, {
      status: res.status,
      headers: {
        "Content-Type": res.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      },
    });
  }

  if (url.pathname === "/ollama/chat") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const res = await fetch(`${env.TOOLS_OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { ...access, "Content-Type": "application/json" },
      body: await request.text(),
    });
    return relay(res);
  }

  if (url.pathname === "/ollama/tags") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const res = await fetch(`${env.TOOLS_OLLAMA_URL}/api/tags`, { headers: access });
    return relay(res);
  }

  return json({ error: "not_found" }, 404);
}

function parseSender(raw) {
  const match = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(raw || "");
  if (match) return { name: match[1] || undefined, email: match[2] };
  return { email: String(raw || "").trim() };
}

// A binding can be a plain Worker secret (string) or a Secrets Store binding ({ get() }).
async function secretValue(binding) {
  if (!binding) return "";
  return typeof binding === "string" ? binding.trim() : String(await binding.get()).trim();
}

// POST /email/send — one plain-text email. Resend when RESEND_API_KEY is bound,
// otherwise Brevo when BREVO_API_KEY is. The sender is EMAIL_FROM.
async function sendEmail(request, env) {
  const body = await request.json().catch(() => null);
  const to = body ? String(body.to || "").trim() : "";
  const subject = body ? String(body.subject || "").trim() : "";
  const text = body ? String(body.body || "") : "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || !subject || !text) {
    return json({ error: "bad_request" }, 400);
  }

  const sender = parseSender(env.EMAIL_FROM);
  if (!sender.email) return json({ error: "sender_not_configured" }, 500);

  const resendKey = await secretValue(env.RESEND_API_KEY);
  if (resendKey) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject: subject.slice(0, 250), text }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      return json({ error: "resend_failed", status: res.status, message: out.message || out.name || "send failed" }, 502);
    }
    return json({ ok: true, provider: "resend", id: out.id || null }, 201);
  }

  const brevoKey = await secretValue(env.BREVO_API_KEY);
  if (!brevoKey) return json({ error: "no_email_provider" }, 500);

  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": brevoKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sender,
      to: [{ email: to }],
      subject: subject.slice(0, 250),
      textContent: text,
    }),
  });

  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    return json({ error: "brevo_failed", status: res.status, message: out.message || out.code || "send failed" }, 502);
  }
  return json({ ok: true, provider: "brevo", id: out.messageId || null }, 201);
}

// Tokens from a DeepSeek completion → lux.agent_usage (what the Aria screen
// shows). Never throws: a usage row is not worth failing a chat over.
// cost_usd stays 0 unless USAGE_PRICES is set to a per-token USD table, e.g.
// {"deepseek-chat":{"in":0.00000027,"hit":0.00000007,"out":0.0000011}}.
async function logUsage(env, bodyText) {
  try {
    const out = JSON.parse(bodyText);
    const u = out && out.usage;
    if (!u) return;
    let cost = 0;
    try {
      const prices = JSON.parse(env.USAGE_PRICES || "{}");
      const p = prices[out.model];
      if (p) {
        const hit = Number(u.prompt_cache_hit_tokens || 0);
        cost =
          (Number(u.prompt_tokens || 0) - hit) * (p.in || 0) +
          hit * (p.hit || 0) +
          Number(u.completion_tokens || 0) * (p.out || 0);
      }
    } catch {
      /* no price table — tokens only */
    }
    await supa(env, "/rest/v1/agent_usage", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        model: String(out.model || "deepseek").slice(0, 60),
        tokens_in: Number(u.prompt_tokens || 0) || 0,
        tokens_out: Number(u.completion_tokens || 0) || 0,
        cache_hit_tokens: Number(u.prompt_cache_hit_tokens || 0) || 0,
        cost_usd: Math.round(cost * 1e6) / 1e6,
      }),
    });
  } catch {
    /* ignore */
  }
}

async function supa(env, path, init = {}) {
  return fetch(`${env.SUPABASE_URL}${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Profile": "lux",
      "Accept-Profile": "lux",
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
}

// A Supabase user JWT → the user's id, but only when their lux profile is admin.
async function verifyAdmin(request, env) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;

  const who = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!who.ok) return null;
  const user = await who.json().catch(() => null);
  const uid = user && user.id;
  if (!uid) return null;

  const res = await supa(env, `/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(uid)}`);
  const rows = await res.json().catch(() => []);
  const role = Array.isArray(rows) && rows[0] ? rows[0].role : null;
  return role === "admin" ? uid : null;
}

async function invoicePdf(request, env) {
  const uid = await verifyAdmin(request, env);
  if (!uid) return json({ error: "unauthorized" }, 401);

  const body = await request.json().catch(() => null);
  const invoiceId = body ? String(body.invoice_id || "") : "";
  const number = body ? String(body.number || "") : "";
  const html = body ? String(body.html || "") : "";
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId) || !/^[A-Za-z0-9-]{4,40}$/.test(number) || !html || html.length > 400000) {
    return json({ error: "bad_request" }, 400);
  }

  const access = {
    "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID || "",
    "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET || "",
  };
  const rendered = await fetch(
    `${env.TOOLS_RENDER_URL}/pdf?token=${encodeURIComponent(env.TOOLS_RENDER_TOKEN || "")}`,
    {
      method: "POST",
      headers: { ...access, "Content-Type": "application/json" },
      body: JSON.stringify({ html, options: { format: "A4", printBackground: true } }),
    },
  );
  if (!rendered.ok) return json({ error: "render_failed", status: rendered.status }, 502);
  const pdf = await rendered.arrayBuffer();

  const key = `invoices/${number}.pdf`;
  const up = await fetch(`${env.SUPABASE_URL}/storage/v1/object/lux-media/${key}`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/pdf",
      "x-upsert": "true",
    },
    body: pdf,
  });
  if (!up.ok) {
    const detail = (await up.text().catch(() => "")).slice(0, 200);
    return json({ error: "upload_failed", status: up.status, detail }, 502);
  }

  const pdfUrl = `${env.SUPABASE_URL}/storage/v1/object/public/lux-media/${key}`;
  const patch = await supa(env, `/rest/v1/invoices?id=eq.${invoiceId}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ pdf_url: pdfUrl }),
  });
  if (!patch.ok) return json({ error: "update_failed", status: patch.status }, 502);

  return json({ ok: true, pdf_url: pdfUrl, bytes: pdf.byteLength });
}

function clamp(raw, fallback, min, max) {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function relay(res) {
  const text = await res.text();
  return new Response(text === "" ? "{}" : text, {
    status: res.ok ? 200 : res.status,
    headers: { "Content-Type": "application/json" },
  });
}
