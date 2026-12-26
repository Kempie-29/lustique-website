import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { homeForRole, useAuth, type Role } from "@/lib/auth/auth";
import { isSupabaseConfigured } from "@/lib/supabase-env";

function AuthPending() {
  return (
    <section className="section">
      <div className="wrap--narrow">
        <p className="muted">Checking your account…</p>
      </div>
    </section>
  );
}

/** Shown when the Supabase project is not configured in this environment. */
function AuthOffline() {
  return (
    <section className="section">
      <div className="wrap--narrow">
        <h1>Your portal</h1>
        <p className="muted">
          The portal isn’t connected yet. If you need us before it is, message the
          studio on WhatsApp and we’ll help you straight away.
        </p>
      </div>
    </section>
  );
}

/** Requires a signed-in user; sends everyone else to sign-in. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (!isSupabaseConfigured) return <AuthOffline />;
  if (loading) return <AuthPending />;
  if (!user) return <Navigate to="/signin" state={{ from: location.pathname }} replace />;
  return <>{children}</>;
}

/** Requires a signed-in user holding one of `roles`. */
export function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, role, loading } = useAuth();
  const location = useLocation();

  if (!isSupabaseConfigured) return <AuthOffline />;
  if (loading) return <AuthPending />;
  if (!user) return <Navigate to="/signin" state={{ from: location.pathname }} replace />;
  // Signed in, but no profile row yet: do not spin forever.
  if (!role) return <AuthOffline />;
  if (!roles.includes(role)) return <Navigate to={homeForRole(role)} replace />;
  return <>{children}</>;
}