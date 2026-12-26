// Supabase client — configured from the environment, never hard-coded.
// Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in `.env.local`.
import { createClient } from "@supabase/supabase-js";
import {
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
  isSupabaseConfigured,
} from "@/lib/supabase-env";

export { isSupabaseConfigured };

/**
 * When the project is not configured we still hand back a client so callers do
 * not need null checks everywhere — but it points at an unreachable local
 * address, so nothing can ever talk to a real project by accident. Every call
 * site already handles a failed request gracefully.
 */
const FALLBACK_URL = "http://localhost:54321";
const FALLBACK_KEY = "public-anon-key-not-configured";

export const supabase = createClient(
  isSupabaseConfigured ? SUPABASE_URL : FALLBACK_URL,
  isSupabaseConfigured ? SUPABASE_ANON_KEY : FALLBACK_KEY,
  {
    auth: {
      persistSession: isSupabaseConfigured,
      autoRefreshToken: isSupabaseConfigured,
    },
  },
);
