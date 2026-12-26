/**
 * Enquiry submission layer — a real, swappable adapter.
 *
 * - If VITE_ENQUIRY_ENDPOINT is set, the payload is POSTed there.
 * - Otherwise (dev mode) it is validated, logged, and persisted to localStorage.
 *
 * The same payload shape is used either way, so wiring a live endpoint later
 * requires no rework.
 */

import { isBeyondBridalOccasion, type DistanceBand, type Occasion } from "@/content/pricing";
import {
  placedHairTotal,
  type BrideInput,
  type EventInput,
  type PartyGroupInput,
  type FlowerGirlsUnder12Input,
  type EstimateLine,
} from "@/lib/pricing";
import { isSupabaseConfigured } from "@/lib/supabase-env";

export interface EnquiryForm {
  occasion: Occasion;
  firstName: string;
  lastName: string;
  email: string;
  mobile: string;
  referral: string;
  weddingDate: string;
  venueName: string;
  venueAddress: string;
  distanceBand: DistanceBand | "";
  bride: BrideInput;
  bridesmaids: PartyGroupInput;
  mothers: PartyGroupInput;
  guests: PartyGroupInput;
  flowerGirlsUnder12: FlowerGirlsUnder12Input;
  flowerGirlsOver12: PartyGroupInput;
  extraArtists: 0 | 1 | 2;
  event: EventInput;
  lesson: { attendees: number };
  style: string;
  inspirationUrl: string;
  notes: string;
  consent: boolean;
  /** Whether the client chose to apply the active offer to their estimate. */
  promoToggle: boolean;
}

export interface EnquiryPayload extends EnquiryForm {
  submittedAt: string;
  estimate: {
    subtotal: number;
    discount: number;
    total: number;
    heads: number;
    isDestination: boolean;
    lines: EstimateLine[];
  };
}

export type EnquiryErrors = Partial<Record<string, string>>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function reconcileError(
  group: PartyGroupInput | FlowerGirlsUnder12Input,
  label: string,
): string | null {
  const placed = placedHairTotal(group.hairCounts);
    if (group.hair <= 0) return null;
    if (placed !== group.hair) {
      const remaining = group.hair - placed;
      if (remaining > 0) {
        return `Place the remaining ${remaining} ${label} hair look(s) by length.`;
      }
      return `You've placed ${Math.abs(remaining)} more ${label} looks than need hair.`;
    }
    return null;
  }

export function validateEnquiry(form: EnquiryForm): EnquiryErrors {
  const errors: EnquiryErrors = {};

  if (!form.firstName.trim()) errors.firstName = "Please tell us your first name.";
  if (!form.email.trim()) errors.email = "Please add an email address.";
  else if (!EMAIL_RE.test(form.email.trim())) errors.email = "That email doesn't look right.";
  if (!form.mobile.trim()) errors.mobile = "Please add a mobile or WhatsApp number.";

  if (form.occasion === "wedding") {
      if (!form.weddingDate) errors.weddingDate = "Please choose your wedding date.";
      if (!form.venueName.trim() && !form.venueAddress.trim())
        errors.venue = "Please add your venue name or address.";
      if (!form.bride.makeup && !form.bride.hair)
        errors.brideServices = "Choose makeup, hair, or both for the bride.";
    }
  
    // Event and beyond-bridal occasions meet away from the studio by default, so
    // they need a venue; a group lesson does not.
    if (
      (form.occasion === "event" || isBeyondBridalOccasion(form.occasion)) &&
      form.event.location === "venue" &&
      !form.venueName.trim() &&
      !form.venueAddress.trim()
    ) {
      errors.venue = "Please add the venue name or address.";
    }

  const groupErrors: [keyof EnquiryErrors, PartyGroupInput | FlowerGirlsUnder12Input, string][] = [
    ["bridesmaidsHair", form.bridesmaids, "bridesmaid"],
    ["mothersHair", form.mothers, "mother"],
    ["guestsHair", form.guests, "guest"],
    ["flowerGirlsOver12Hair", form.flowerGirlsOver12, "flower girl"],
    ["flowerGirlsUnder12Hair", form.flowerGirlsUnder12, "flower girl"],
  ];
  for (const [key, group, label] of groupErrors) {
    const message = reconcileError(group, label);
    if (message) errors[key] = message;
  }

  if (!form.consent) errors.consent = "Please agree to the POPIA consent to continue.";

  return errors;
}

export interface SubmitResult {
  ok: boolean;
  message: string;
}

const STORAGE_KEY = "lustique:enquiries";

export function getEndpoint(): string | undefined {
  const value = import.meta.env?.VITE_ENQUIRY_ENDPOINT as string | undefined;
  return value && value.trim().length > 0 ? value : undefined;
}

/**
 * Persist the enquiry to the live backend (`lux.booking_requests`). Returns null
 * when the backend is unreachable so the caller can fall back to the endpoint or
 * local dev storage — the public estimator must never break because of it.
 */
async function tryDatabase(payload: EnquiryPayload): Promise<SubmitResult | null> {
  // Not configured: don't even try. The caller falls through to the endpoint or
  // to the dev-mode store, and `submitEnquiry` reports the outcome honestly.
  if (!isSupabaseConfigured) return null;

  try {
    // Imported on demand so the SDK stays out of the public pages' bundle.
    const [{ supabase }, { createBookingRequest }] = await Promise.all([
      import("@/lib/supabase"),
      import("@/lib/data/bookings"),
    ]);

    const { data } = await supabase.auth.getUser();
    const userId = data.user?.id ?? null;

    const result = await createBookingRequest({
      user_id: userId,
      occasion: payload.occasion,
      full_name: [payload.firstName, payload.lastName].filter(Boolean).join(" ") || null,
      email: payload.email || null,
      mobile: payload.mobile || null,
      wedding_date: payload.occasion === "wedding" ? payload.weddingDate || null : null,
      venue_name: payload.venueName || null,
      venue_address: payload.venueAddress || null,
      estimate_total: payload.estimate?.total ?? null,
      payload: payload as unknown as Record<string, unknown>,
    });

    return result.ok ? { ok: true, message: "Your enquiry is with us." } : null;
  } catch {
    return null;
  }
}

export async function submitEnquiry(payload: EnquiryPayload): Promise<SubmitResult> {
  // 1 · Live backend (the tracked request the dashboard/portal work from).
  const fromDb = await tryDatabase(payload);
  if (fromDb) return fromDb;

  // 2 · Optional configured endpoint.
  const endpoint = getEndpoint();

  if (endpoint) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        return { ok: false, message: "We couldn't send your enquiry. Please try again or message us on WhatsApp." };
      }
      return { ok: true, message: "Your enquiry is with us." };
    } catch {
      return { ok: false, message: "We couldn't send your enquiry. Please try again or message us on WhatsApp." };
    }
  }

  // 3 · Dev mode: keep the payload on this machine so the form can be exercised
  // without a backend.
  if (import.meta.env.DEV) {
    // eslint-disable-next-line no-console
    console.info("[Lustique] enquiry (dev mode):", payload);
    try {
      const existing = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as unknown[];
      existing.push(payload);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
    } catch {
      /* storage unavailable — the console log above is still the record */
    }
    return { ok: true, message: "Your enquiry is with us." };
  }

  // Nothing accepted it. Never tell a bride her enquiry arrived when it did not.
  return {
    ok: false,
    message: "We couldn't send your enquiry. Please try again or message us on WhatsApp.",
  };
}
  
export interface VenueMatchLog {
  query: string;
  matched: boolean;
  source: "directory" | "here" | "band" | "none";
  at: string;
}

/**
 * Optional analytics hook for venue resolution. There is no backend yet, so
 * this is a no-op; wire it to `/api/venue-match-log` later with no other change.
 */
export async function logVenueMatch(entry: VenueMatchLog): Promise<void> {
  void entry;
}