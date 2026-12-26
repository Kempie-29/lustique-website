/**
 * Supabase configuration, read from the environment only.
 *
 * Kept in its own module (no SDK import) so public pages can check
 * `isSupabaseConfigured` without pulling `@supabase/supabase-js` into the
 * initial bundle.
 */
export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? "").trim();
export const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? "").trim();

/** True when both the URL and the publishable key are present. */
export const isSupabaseConfigured = SUPABASE_URL.length > 0 && SUPABASE_ANON_KEY.length > 0;
