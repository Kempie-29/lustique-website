import { lux } from "@/lib/supabase";

/**
 * Typed wrappers for the P8 growth RPCs (supabase/migrations/0011_growth.sql):
 * the weekly reflection's proposals, the research briefs and their sources.
 */

export interface ReflectionProposal {
  kind: string;
  why: string;
  args?: Record<string, unknown>;
}

export interface ReflectionRow {
  id: string;
  week_start: string;
  critique: string | null;
  proposal: { proposals?: ReflectionProposal[] } | null;
  decision: "approved" | "dismissed" | null;
  decided_at: string | null;
  created_at: string;
}

export interface BriefRow {
  id: string;
  question: string;
  body_md: string | null;
  status: string;
  as_of: string;
}

export interface SourceRow {
  id: string;
  brief_id: string | null;
  url: string;
  title: string | null;
  fetched_at: string;
}

export interface SuggestionRow {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  status: string;
  created_at: string;
}

/** Suggestions the agent wrote (`lux.propose`, `decide_reflection`) and nobody has decided yet. */
export async function fetchSuggestions(limit = 10): Promise<SuggestionRow[]> {
  const { data, error } = await lux()
    .from("agent_suggestions")
    .select("id,kind,title,body,status,created_at")
    .eq("status", "open")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data as SuggestionRow[]) ?? [];
}

export async function decideSuggestion(
  id: string,
  decision: "approved" | "dismissed",
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await lux().rpc("decide_suggestion", { p_id: id, p_decision: decision });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function fetchReflections(limit = 3): Promise<ReflectionRow[]> {
  const { data, error } = await lux()
    .from("agent_reflections")
    .select("id,week_start,critique,proposal,decision,decided_at,created_at")
    .order("week_start", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data as ReflectionRow[]) ?? [];
}

export async function fetchBriefs(limit = 3): Promise<{ briefs: BriefRow[]; sources: SourceRow[] }> {
  const { data, error } = await lux()
    .from("briefs")
    .select("id,question,body_md,status,as_of")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  const briefs = (data as BriefRow[]) ?? [];
  if (briefs.length === 0) return { briefs, sources: [] };

  const { data: srcs, error: srcError } = await lux()
    .from("research_sources")
    .select("id,brief_id,url,title,fetched_at")
    .in("brief_id", briefs.map((b) => b.id))
    .order("fetched_at", { ascending: false });
  if (srcError) throw new Error(srcError.message);
  return { briefs, sources: (srcs as SourceRow[]) ?? [] };
}

export async function decideReflection(
  id: string,
  decision: "approved" | "dismissed",
  index: number | null,
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await lux().rpc("decide_reflection", {
    p_id: id,
    p_decision: decision,
    p_index: index,
  });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function savePreference(rule: string, scope?: string | null): Promise<{ ok: boolean; error?: string }> {
  const { error } = await lux().rpc("save_preference", {
    p_rule: rule,
    p_scope: scope ?? null,
    p_source: "weekly_review",
  });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function createTask(
  title: string,
  detail?: string | null,
  due?: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await lux().rpc("create_task", {
    p_title: title,
    p_detail: detail ?? null,
    p_due: due ?? null,
  });
  return error ? { ok: false, error: error.message } : { ok: true };
}
