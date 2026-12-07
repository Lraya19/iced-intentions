// ═══════════════════════════════════════════════════════════════
// Iced Intentions — Auth (email one-time CODE via Supabase)
// ───────────────────────────────────────────────────────────────
// Passwordless: the customer enters their email, receives a 6-digit
// code, types it back into the site, and is signed in ON THE SPOT —
// no page reload, no jumping to a new tab. No passwords.
// ═══════════════════════════════════════════════════════════════

import { supabase, isSupabaseConfigured } from './supabase';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

// Send a one-time sign-in CODE to the given email.
// `fullName` is stored in user metadata on first sign-up so we can
// greet them and prefill checkout. Works whether they're new or returning.
//
// Codes go out through our own `send-login-code` function (Resend).
// Supabase's built-in mailer only allows ~2 emails an hour for the whole
// site, which is what produced "email rate limit exceeded". It's kept
// only as a fallback if our function is unreachable.
export async function sendLoginCode(email, fullName) {
  if (!isSupabaseConfigured) {
    throw new Error('Accounts are not available right now.');
  }
  const cleanEmail = email.trim();
  const cleanName = fullName ? fullName.trim() : '';

  let res = null;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/send-login-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
        'apikey': SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ email: cleanEmail, fullName: cleanName || undefined }),
    });
  } catch {
    res = null; // network hiccup: fall through to the backup mailer
  }

  if (res?.ok) return;
  // Our function answered with something the customer should see
  // (bad email, "we just sent you one"): show it rather than retrying.
  if (res && (res.status === 400 || res.status === 429)) {
    let message = 'Could not send your code.';
    try { message = (await res.json())?.error || message; } catch { /* ignore */ }
    throw new Error(message);
  }

  const { error } = await supabase.auth.signInWithOtp({
    email: cleanEmail,
    options: {
      shouldCreateUser: true,
      data: cleanName ? { full_name: cleanName } : undefined,
    },
  });
  if (error) {
    if ((error.message || '').toLowerCase().includes('rate limit')) {
      throw new Error('Lots of sign-ins right now. Please try again in a few minutes.');
    }
    throw new Error(error.message || 'Could not send your code.');
  }
}

// Verify the 6-digit code and establish the session immediately.
export async function verifyLoginCode(email, token) {
  if (!isSupabaseConfigured) {
    throw new Error('Accounts are not available right now.');
  }
  const { data, error } = await supabase.auth.verifyOtp({
    email: email.trim(),
    token: String(token).trim(),
    type: 'email',
  });
  if (error) {
    // Friendlier message for the common wrong/expired case.
    const m = (error.message || '').toLowerCase();
    if (m.includes('expired') || m.includes('invalid') || m.includes('token')) {
      throw new Error('That code didn\'t work. Double-check it or request a new one.');
    }
    throw new Error(error.message || 'Could not verify your code.');
  }
  return data?.user ?? null;
}

// Get the current session's user (or null).
export async function getCurrentUser() {
  if (!isSupabaseConfigured) return null;
  const { data } = await supabase.auth.getUser();
  return data?.user ?? null;
}

// Subscribe to auth state changes. Calls cb(user|null) on every change
// (sign-in, sign-out, token refresh). Returns an unsubscribe function.
export function onAuthChange(cb) {
  if (!isSupabaseConfigured) { cb(null); return () => {}; }
  supabase.auth.getUser().then(({ data }) => cb(data?.user ?? null));
  const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
    cb(session?.user ?? null);
  });
  return () => sub?.subscription?.unsubscribe?.();
}

export async function signOut() {
  if (!isSupabaseConfigured) return;
  await supabase.auth.signOut();
}

// A friendly display name from a user object.
export function displayName(user) {
  if (!user) return '';
  return user.user_metadata?.full_name
    || user.user_metadata?.name
    || (user.email ? user.email.split('@')[0] : 'friend');
}
