// ═══════════════════════════════════════════════════════════════
// Iced Intentions — Sign-in codes (Resend)
// ───────────────────────────────────────────────────────────────
// Supabase's built-in mailer allows ~2 emails per hour for the WHOLE
// project. Two sign-ups in an hour and everyone after got "email rate
// limit exceeded". So we mint the code ourselves and send it through
// Resend, the same as order emails.
//
// How: auth.admin.generateLink() creates the one-time code (and the user,
// if new) WITHOUT sending anything, and hands the code back. We email it.
// The browser then verifies it exactly as before with
// verifyOtp({ type: 'email' }), so sessions work the same way.
//
// ── NOT AN OPEN RELAY ──────────────────────────────────────────
// Callable without a login (that's the point), so it takes only an email
// and an optional name, sends one fixed message, and rate-limits itself
// per email, per IP and site-wide from public.login_code_requests.
//
// Deploy:  supabase functions deploy send-login-code --no-verify-jwt
// Secrets: RESEND_API_KEY, RESEND_FROM (shared with send-email)
// ═══════════════════════════════════════════════════════════════

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const EMAIL_COOLDOWN_S = 30;   // between codes to one address
const EMAIL_PER_HOUR = 6;      // codes to one address
const IP_PER_HOUR = 30;        // codes from one network
const SITE_PER_HOUR = 300;     // everything, as a backstop

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function renderHtml(code: string, firstName: string): string {
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#FAF1E4;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#FFFEFA;border:1px solid rgba(92,58,33,0.12);border-radius:12px;">
    <tr><td style="padding:28px 30px;">
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:26px;color:#2A1810;font-style:italic;margin-bottom:4px;">Iced Intentions</div>
      <div style="height:1px;background:rgba(92,58,33,0.15);margin:14px 0 20px 0;"></div>
      <p style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#3D2817;margin:0 0 18px 0;">Hi ${esc(firstName)}, here's your sign-in code:</p>
      <div style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:#2A1810;background:#FAF1E4;border-radius:10px;padding:16px 0;text-align:center;">${esc(code)}</div>
      <p style="font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#3D2817;margin:18px 0 0 0;">Type it into the site to sign in and start collecting stamps — your 11th drink is on us.</p>
      <p style="font-family:Helvetica,Arial,sans-serif;font-size:12px;color:#8A6A52;margin:22px 0 0 0;padding-top:16px;border-top:1px solid rgba(92,58,33,0.12);">Didn't ask for this? You can ignore this email — nobody can sign in without the code.</p>
    </td></tr>
  </table>
</body></html>`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  try {
    const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
    const RESEND_FROM = Deno.env.get("RESEND_FROM") || "Iced Intentions <onboarding@resend.dev>";
    if (!RESEND_API_KEY) {
      console.error("send-login-code is not configured (RESEND_API_KEY missing)");
      return json({ error: "Email is not configured." }, 503);
    }

    const body = await req.json().catch(() => ({})) as { email?: unknown; fullName?: unknown };
    const email = String(body.email ?? "").trim().toLowerCase();
    const fullName = typeof body.fullName === "string" ? body.fullName.trim().slice(0, 80) : "";
    if (email.length > 254 || !EMAIL_RE.test(email)) {
      return json({ error: "Please enter a valid email address." }, 400);
    }

    const ip = (
      req.headers.get("cf-connecting-ip") ||
      req.headers.get("x-forwarded-for")?.split(",")[0] ||
      ""
    ).trim() || null;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );

    // ── Rate limits ──────────────────────────────────────────────
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const [byEmail, byIp, site] = await Promise.all([
      supabase.from("login_code_requests").select("created_at")
        .eq("email", email).gte("created_at", hourAgo)
        .order("created_at", { ascending: false }).limit(EMAIL_PER_HOUR),
      ip
        ? supabase.from("login_code_requests").select("id", { count: "exact", head: true })
          .eq("ip", ip).gte("created_at", hourAgo)
        : Promise.resolve({ count: 0, error: null }),
      supabase.from("login_code_requests").select("id", { count: "exact", head: true })
        .gte("created_at", hourAgo),
    ]);
    // A failed read here shouldn't lock customers out; log it and carry on.
    if (byEmail.error) console.error("Limiter read (email) failed:", byEmail.error.message);
    if (byIp.error) console.error("Limiter read (ip) failed:", byIp.error.message);
    if (site.error) console.error("Limiter read (site) failed:", site.error.message);

    const recent = byEmail.data ?? [];
    if (recent.length) {
      const waited = (Date.now() - Date.parse(recent[0].created_at)) / 1000;
      if (waited < EMAIL_COOLDOWN_S) {
        const wait = Math.ceil(EMAIL_COOLDOWN_S - waited);
        return json({ error: `We just sent you a code. Check your inbox (and spam), or try again in ${wait} seconds.` }, 429);
      }
    }
    if (recent.length >= EMAIL_PER_HOUR) {
      return json({ error: "Too many codes for this email. Please use the latest one, or try again in a little while." }, 429);
    }
    if ((byIp.count ?? 0) >= IP_PER_HOUR || (site.count ?? 0) >= SITE_PER_HOUR) {
      return json({ error: "Lots of sign-ins right now. Please try again in a few minutes." }, 429);
    }

    const { error: logErr } = await supabase.from("login_code_requests").insert({ email, ip });
    if (logErr) console.error("Limiter insert failed:", logErr.message);

    // ── Mint the code (creates the account if it's new) ───────────
    const { data, error } = await supabase.auth.admin.generateLink({
      type: "magiclink",
      email,
      ...(fullName ? { options: { data: { full_name: fullName } } } : {}),
    });
    const code = data?.properties?.email_otp;
    if (error || !code) {
      console.error("generateLink failed:", error?.message ?? "no email_otp returned");
      return json({ error: "Could not create your code. Please try again." }, 502);
    }

    const existingName = (data.user?.user_metadata as Record<string, unknown> | undefined)?.full_name;
    const firstName = String(fullName || existingName || "there").split(" ")[0] || "there";

    // ── Send it ────────────────────────────────────────────────
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: [email],
        subject: `${code} is your Iced Intentions code`,
        html: renderHtml(code, firstName),
        text: `Hi ${firstName}, your Iced Intentions sign-in code is ${code}.\n\nDidn't ask for this? You can ignore this email.`,
      }),
    });
    if (!res.ok) {
      console.error(`Resend ${res.status}:`, await res.text());
      return json({ error: "Could not send your code. Please try again." }, 502);
    }

    return json({ ok: true }, 200);
  } catch (err) {
    console.error("Unexpected error in send-login-code:", err);
    return json({ error: "Something went wrong sending your code." }, 500);
  }
});

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
