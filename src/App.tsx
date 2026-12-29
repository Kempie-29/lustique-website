import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { SiteLayout } from "@/components/SiteLayout";
import { RequireAuth, RequireRole } from "@/components/auth/RequireRole";
import { AuthProvider } from "@/lib/auth/auth";
import About from "@/pages/About";
import CatchAll from "@/pages/CatchAll";
import Contact from "@/pages/Contact";
import Faq from "@/pages/Faq";
import GuideDetail from "@/pages/GuideDetail";
import Guides from "@/pages/Guides";
import Index from "@/pages/Index";
import Journal from "@/pages/Journal";
import JournalDetail from "@/pages/JournalDetail";
import Portfolio from "@/pages/Portfolio";
import Pricing from "@/pages/Pricing";
import Privacy from "@/pages/Privacy";
import Quote from "@/pages/Quote";
import Services from "@/pages/Services";
import Team from "@/pages/Team";
import Terms from "@/pages/Terms";
import ThankYou from "@/pages/ThankYou";
import Vendors from "@/pages/Vendors";

/**
 * Private areas are split into their own chunks. A visitor reading the
 * marketing pages never downloads the portal/dashboard code, and the Supabase
 * SDK is only fetched once a private route is actually opened.
 */
const SignIn = lazy(() => import("@/pages/SignIn"));
const Portal = lazy(() => import("@/pages/portal/Portal"));
const DashboardLayout = lazy(() =>
  import("@/components/dashboard/DashboardLayout").then((m) => ({ default: m.DashboardLayout })),
);
const DashboardHome = lazy(() => import("@/pages/dashboard/DashboardHome"));
const RequestsPage = lazy(() => import("@/pages/dashboard/RequestsPage"));
const MessagesPage = lazy(() => import("@/pages/dashboard/MessagesPage"));
const AvailabilityPage = lazy(() => import("@/pages/dashboard/AvailabilityPage"));
const BookingsPage = lazy(() => import("@/pages/dashboard/BookingsPage"));
const MoneyPage = lazy(() => import("@/pages/dashboard/MoneyPage"));
const AriaPage = lazy(() => import("@/pages/dashboard/AriaPage"));
const ReportsPage = lazy(() => import("@/pages/dashboard/ReportsPage"));
const ContentPage = lazy(() => import("@/pages/dashboard/ContentPage"));
const ArtistsPage = lazy(() => import("@/pages/dashboard/ArtistsPage"));

function RouteFallback() {
  return (
    <section className="section">
      <div className="wrap--narrow">
        <p className="muted">One moment…</p>
      </div>
    </section>
  );
}

const App = () => (
  <BrowserRouter>
    <AuthProvider>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          {/* Public marketing site */}
          <Route element={<SiteLayout />}>
            <Route path="/" element={<Index />} />
            <Route path="/quote" element={<Quote />} />
            <Route path="/thank-you" element={<ThankYou />} />

            <Route path="/about" element={<About />} />
            <Route path="/services" element={<Services />} />
            <Route path="/team" element={<Team />} />
            <Route path="/portfolio" element={<Portfolio />} />
            <Route path="/pricing" element={<Pricing />} />

            <Route path="/guides" element={<Guides />} />
            <Route path="/guides/:slug" element={<GuideDetail />} />
            <Route path="/journal" element={<Journal />} />
            <Route path="/journal/:slug" element={<JournalDetail />} />

            <Route path="/faq" element={<Faq />} />
            <Route path="/contact" element={<Contact />} />
            <Route path="/vendors" element={<Vendors />} />

            <Route path="/terms" element={<Terms />} />
            <Route path="/privacy" element={<Privacy />} />

            <Route path="*" element={<CatchAll />} />
          </Route>

          {/* Accounts & private areas — noindex, disallowed in robots.txt */}
          <Route path="/signin" element={<SignIn />} />

          <Route
            path="/portal"
            element={
              <RequireAuth>
                <Portal />
              </RequireAuth>
            }
          />

          <Route
            path="/dashboard"
            element={
              <RequireRole roles={["admin", "artist"]}>
                <DashboardLayout />
              </RequireRole>
            }
          >
            <Route index element={<DashboardHome />} />
            <Route path="requests" element={<RequestsPage />} />
            <Route path="bookings" element={<BookingsPage />} />
            <Route path="money" element={<MoneyPage />} />
            <Route path="aria" element={<AriaPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="content" element={<ContentPage />} />
            <Route path="messages" element={<MessagesPage />} />
            <Route path="availability" element={<AvailabilityPage />} />
            <Route
              path="artists"
              element={
                <RequireRole roles={["admin"]}>
                  <ArtistsPage />
                </RequireRole>
              }
            />
          </Route>
        </Routes>
      </Suspense>
    </AuthProvider>
  </BrowserRouter>
);

export default App;
