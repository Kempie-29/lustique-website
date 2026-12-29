import { lux } from "@/lib/supabase";

/**
 * Typed wrappers for the P7 money RPCs (supabase/migrations/0010_money.sql).
 * Reads go through RLS (an admin sees every invoice, a bride sees her own);
 * every write is an RPC so it is audited and role-checked in the database.
 */

export interface InvoiceLine {
  name: string;
  qty: number;
  unit_cents: number;
  amount_cents?: number;
}

export interface BankDetails {
  name: string;
  bank: string;
  account: string;
  branch: string;
  reference?: string;
}

export interface InvoiceRow {
  id: string;
  number: string | null;
  request_id: string | null;
  client_email: string | null;
  line_items: InvoiceLine[];
  total_cents: number;
  due_date: string | null;
  status: "draft" | "sent" | "paid" | "void";
  bank_snapshot: BankDetails | null;
  pdf_url: string | null;
  issued_at: string | null;
  paid_at: string | null;
  created_at: string;
  kind: "deposit" | "final";
  vat_rate: number;
  deposit_cents: number | null;
}

export interface PaymentRow {
  id: string;
  invoice_id: string | null;
  amount_cents: number;
  method: "card" | "eft" | "cash" | string;
  status: string;
  reference: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface WriteResult {
  ok: boolean;
  error?: string;
}

export const INVOICE_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  sent: "Issued",
  paid: "Paid",
  void: "Void",
};

export async function fetchInvoices(): Promise<InvoiceRow[]> {
  const { data, error } = await lux().from("invoices").select("*").order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data as InvoiceRow[]) ?? [];
}

export async function fetchPayments(): Promise<PaymentRow[]> {
  const { data, error } = await lux()
    .from("payments")
    .select("id,invoice_id,amount_cents,method,status,reference,paid_at,created_at")
    .eq("status", "paid")
    .order("paid_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data as PaymentRow[]) ?? [];
}

export async function fetchBankDetails(): Promise<BankDetails | null> {
  const { data, error } = await lux().from("settings").select("value").eq("key", "bank_details").maybeSingle();
  if (error || !data) return null;
  const value = (data as { value?: BankDetails }).value;
  return value && typeof value.account === "string" ? value : null;
}

export async function saveBankDetails(details: BankDetails): Promise<WriteResult> {
  const { error } = await lux().rpc("save_bank_details", { p: details });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function createInvoice(input: {
  requestId: string;
  lines: { name: string; qty: number; unit_cents: number }[];
  due?: string | null;
  kind: "deposit" | "final";
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const { data, error } = await lux().rpc("create_invoice", {
    p_request: input.requestId,
    p_line_items: input.lines,
    p_due: input.due || null,
    p_kind: input.kind,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, id: typeof data === "string" ? data : undefined };
}

export async function issueInvoice(id: string): Promise<{ ok: boolean; number?: string; error?: string }> {
  const { data, error } = await lux().rpc("issue_invoice", { p_id: id });
  if (error) return { ok: false, error: error.message };
  const result = (data ?? {}) as { number?: string };
  return { ok: true, number: result.number };
}

export async function queueInvoiceEmail(input: {
  id: string;
  to: string;
  subject: string;
  body: string;
}): Promise<{ ok: boolean; outboxId?: string; error?: string }> {
  const { data, error } = await lux().rpc("queue_invoice_email", {
    p_id: input.id,
    p_to: input.to,
    p_subject: input.subject,
    p_body: input.body,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, outboxId: typeof data === "string" ? data : undefined };
}

export async function recordPayment(input: {
  invoiceId: string;
  amountCents: number;
  method: "eft" | "cash" | "card";
  reference?: string | null;
}): Promise<{ ok: boolean; balanceCents?: number; error?: string }> {
  const { data, error } = await lux().rpc("record_payment", {
    p_invoice: input.invoiceId,
    p_amount: input.amountCents,
    p_method: input.method,
    p_reference: input.reference ?? null,
  });
  if (error) return { ok: false, error: error.message };
  const result = (data ?? {}) as { balance_cents?: number };
  return { ok: true, balanceCents: result.balance_cents };
}

export async function markInvoicePaid(id: string): Promise<{ ok: boolean; error?: string }> {
  const { error } = await lux().rpc("mark_invoice_paid", { p_id: id });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Sum of paid cents for one invoice (from the payments list already loaded). */
export function paidFor(payments: PaymentRow[], invoiceId: string): number {
  return payments.filter((p) => p.invoice_id === invoiceId).reduce((sum, p) => sum + p.amount_cents, 0);
}
