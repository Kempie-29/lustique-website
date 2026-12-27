import { lux } from "@/lib/supabase";

/**
 * Typed wrappers for the `lux` RPC API (supabase/migrations/0006_api.sql).
 * The dashboard never writes tables directly — every mutation goes through
 * one of these, so it is audited and role-checked in the database.
 */

export interface Snapshot {
  today: string;
  new_enquiries: number;
  in_review: number;
  awaiting_acceptance: number;
  confirmed_upcoming: number;
  weddings_next_7d: number;
  oldest_new_hours: number;
  pipeline_value: number;
  enquiries_7d: number;
  unpaid_invoices: number;
  open_tasks: number;
  generated_at: string;
}

export interface RpcResult {
  ok: boolean;
  error?: string;
}

function fail(error: { message: string } | null): RpcResult {
  return { ok: false, error: error?.message ?? "Something went wrong." };
}

export async function fetchSnapshot(): Promise<Snapshot | null> {
  const { data, error } = await lux().rpc("snapshot");
  if (error) throw new Error(error.message);
  return (data as Snapshot) ?? null;
}

export async function setRequestStatus(
  id: string,
  status: string,
  note?: string | null,
): Promise<RpcResult> {
  const { error } = await lux().rpc("set_request_status", {
    p_id: id,
    p_status: status,
    p_note: note ?? null,
  });
  return error ? fail(error) : { ok: true };
}

export async function assignArtist(
  requestId: string,
  artistId: string | null,
): Promise<RpcResult> {
  if (!artistId) return { ok: true };
  const { error } = await lux().rpc("assign_artist", {
    p_request: requestId,
    p_artist: artistId,
  });
  return error ? fail(error) : { ok: true };
}

/** Admin only — the human gate. A service-role caller is refused by the DB. */
export async function sendQuote(input: {
  requestId: string;
  to: string;
  subject: string;
  body: string;
}): Promise<{ ok: boolean; outboxId?: string; error?: string }> {
  const { data, error } = await lux().rpc("send_quote", {
    p_request: input.requestId,
    p_to: input.to,
    p_subject: input.subject,
    p_body: input.body,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, outboxId: data as string };
}

/** The 60-second hold-to-undo. Returns true when the send was cancelled. */
export async function cancelOutbox(id: string): Promise<boolean> {
  const { data, error } = await lux().rpc("cancel_outbox", { p_id: id });
  if (error) return false;
  return Boolean(data);
}

export async function enqueue(
  kind: string,
  payload: Record<string, unknown> = {},
  dedupeKey?: string,
): Promise<string | null> {
  const { data, error } = await lux().rpc("enqueue", {
    p_kind: kind,
    p_payload: payload,
    p_dedupe: dedupeKey ?? null,
  });
  return error ? null : (data as string);
}

export interface RevenueSummary {
  from: string;
  to: string;
  quoted: number;
  collected_cents: number;
  confirmed: number;
}

export async function fetchRevenue(from: string, to: string): Promise<RevenueSummary | null> {
  const { data, error } = await lux().rpc("revenue_summary", { p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return (data as RevenueSummary) ?? null;
}
