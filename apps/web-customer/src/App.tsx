/**
 * The customer PWA: the request flow, live tracking, and the offline paths that must never break.
 *
 * THE FLOW (docs/ROADMAP.md Phase 3):
 *   problem → vehicle → location → destination → price → confirm → tracking → rating
 *
 * The three rules that shape this file:
 *
 *  1. **The price comes from the server.** The client sends coordinates and a vehicle class; it never
 *     sends a price, and the number the driver confirms is the one the tariff engine computed
 *     (AGENTS.md §6, ADR-0010).
 *  2. **The SOS and the emergency numbers never depend on this app being alive.** They are native
 *     `tel:` and `sms:` anchors — the phone's OS handles them with the radio off, with JavaScript
 *     dead, with the service worker serving a cached shell.
 *  3. **A request survives the network.** The confirm step writes to the offline queue with the
 *     idempotency key the server will use, so a retry after a dead connection maps to the SAME
 *     request instead of sending a second provider.
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";

import { EmergencyNumbers, LanguageSwitcher } from "@roadhelp/ui";
import type { EmergencyNumber } from "@roadhelp/ui";
import {
  PROBLEM_TYPES,
  VEHICLE_CLASSES,
  type Locale,
  type ProblemType,
  type RequestStatus,
  type VehicleClass,
} from "@roadhelp/shared";

import { useMessages } from "./i18n/messages";
import {
  ApiError,
  accessToken,
  cancelRequest,
  confirmRequest,
  createRequest,
  emergencyNumbers,
  formatMoney,
  mintIdempotencyKey,
  readProposals,
  readRequest,
  declineAllProposals,
  selectProposal,
  setBudget,
  shareLink,
  signOut,
  type EmergencyNumberEntry,
  type GeoPoint,
  type OfferProposal,
  type PriceSnapshot,
  type ProposalBoard,
  type RequestRecord,
} from "./api/client.js";
import { useRoute } from "./router.js";
import { TripPage } from "./trips/TripPage.js";
import { AuthPanel, SessionBadge } from "./auth/AuthPanel.js";
import { useSession } from "./auth/useSession.js";
/**
 * The map is loaded on demand: maplibre-gl and the PMTiles reader are ~1 MB of the bundle, and a
 * driver on a 3G connection must not wait for them to see the SOS button and the first step of the
 * flow. The flow's coordinate text renders whether or not the map arrives.
 */
const MapView = lazy(() =>
  import("./map/MapView.js").then((module) => ({ default: module.MapView })),
);
import { useTracking, smsLink } from "./tracking/useTracking.js";
import { enqueue, flushQueue, loadQueue, type QueuedRequest } from "./offline/queue.js";

/** The steps of the flow, in order. */
type Step = "problem" | "vehicle" | "location" | "destination" | "price" | "proposals" | "tracking";

/** What the driver has chosen so far. */
interface Draft {
  problemType: ProblemType | null;
  vehicleClass: VehicleClass | null;
  pickup: GeoPoint | null;
  pickupManual: boolean;
  destination: GeoPoint | null;
  /**
   * The idempotency key minted when this draft began, and kept for its whole life.
   *
   * The quote POST and the confirm POST both carry it, so the server sees ONE request: the row the
   * price was computed on IS the row that gets dispatched, and the price the driver approved is the
   * price that is frozen into the snapshot (AGENTS.md §6, ADR-0010).
   */
  idempotencyKey: string;
}

const EMPTY_DRAFT: Draft = {
  problemType: null,
  vehicleClass: null,
  pickup: null,
  pickupManual: false,
  destination: null,
  idempotencyKey: mintIdempotencyKey(),
};

export interface AppProps {
  readonly locale: Locale;
  onLocaleChange: (next: Locale) => void;
}

export function App({ locale, onLocaleChange }: AppProps): ReactElement {
  const t = useMemo(() => useMessages(locale), [locale]);
  // The route comes from the address bar, not from in-app state: a recipient opens
  // `${CUSTOMER_APP_URL}/trips/{token}` cold, and that URL must render the trip page without a
  // navigation first (KL-40).
  const route = useRoute();
  // The session, which is restored from the TAB's refresh token before the app decides the driver is
  // signed out — a reload mid-request must not land on a login form (KL-37).
  const session = useSession();

  /**
   * What the app shows instead of the flow, while the driver signs in.
   *
   * A 401 from a route that needs a session is not an error to report: it is the app's cue to ask for
   * the one thing it is missing. The action that was refused is remembered so it can be retried once
   * the session exists, rather than making the driver walk the flow again.
   */
  const [retry, setRetry] = useState<(() => void) | null>(null);

  const [step, setStep] = useState<Step>("problem");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [price, setPrice] = useState<PriceSnapshot | null>(null);
  const [request, setRequest] = useState<RequestRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queue, setQueue] = useState<readonly QueuedRequest[]>(() => loadQueue());
  const [rating, setRating] = useState(0);
  const [board, setBoard] = useState<ProposalBoard | null>(null);
  const [selectionKey, setSelectionKey] = useState(() => mintIdempotencyKey());
  const [proposalBusy, setProposalBusy] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);

  // The queue is flushed whenever the browser says the network is back, and once a SESSION exists:
  // an item queued on a previous visit is still there (localStorage), and this is what sends it.
  //
  // The session is a dependency, not a detail. On boot the tab holds only a refresh token, and the
  // access token arrives after an async exchange; a flush that ran first sent an unauthenticated
  // create, which the API refuses (correctly) and the queue then keeps forever. Gating on the
  // session makes the mount flush happen when there is a token to send it with, and the `online`
  // listener still covers the reconnect case.
  const flush = useCallback(async (): Promise<void> => {
    setQueue(await flushQueue());
  }, []);

  useEffect(() => {
    // A queued request is created on the server WITH the customer's token: flushing while the session
    // is still restoring sent an unauthenticated create, which the API rightly refused and the queue
    // then kept forever. A late sign-in flips the status, which re-runs this effect.
    if (session.status !== "signedIn") return;
    void flush();
    const onOnline = (): void => {
      void flush();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flush, session.status]);

  // The tracking subscription exists only once a request does.
  const tracking = useTracking(request?.id ?? null, {
    token: accessToken(),
    // The stream can miss an event; the database cannot. This is the re-sync a reconnect (and every
    // fifteen seconds) owes, and it RETURNS the status it read so the hook can show it even when no
    // socket frame arrived.
    onSync: useCallback(async (): Promise<string | null> => {
      if (request === null) return null;
      try {
        const fresh = await readRequest(request.id);
        setRequest(fresh);
        return fresh.status;
      } catch {
        // An offline reconnect must not clear a request the driver is watching: the last known state
        // stays on screen until the next successful sync.
        return null;
      }
    }, [request]),
    // A status the driver is watching is re-read as soon as the stream announces it, so the
    // timeline, the rating prompt and the cancel rules all describe the request that EXISTS.
    onStatusChange: useCallback(
      (_status: string) => {
        if (request === null) return;
        void readRequest(request.id)
          .then(setRequest)
          .catch(() => {
            // A failed re-read keeps the last known state: the socket hint already updated the
            // phase, and blanking the screen would be worse than showing a stale-but-true row.
          });
      },
      [request],
    ),
  });

  // While the customer is choosing, the proposal list is polled: a driver's proposal arrives from a
  // phone, not from this tab, and the socket event is only a hint to re-read. A status of ACCEPTED
  // (another tab selected, or the budget auto-selected) moves the flow to tracking.
  useEffect(() => {
    if (step !== "proposals" || request === null) return;
    const cancelled = { value: false };
    const load = async (): Promise<void> => {
      try {
        const fresh = await readProposals(request.id);
        if (cancelled.value) return;
        setBoard(fresh);
        if (fresh.status === "ACCEPTED") {
          setRequest(await readRequest(request.id));
          setStep("tracking");
        }
      } catch {
        // Keep the last list on a transient failure; the next poll re-reads the server's truth.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 2_500);
    return () => {
      cancelled.value = true;
      window.clearInterval(timer);
    };
  }, [step, request?.id]);

  useEffect(() => {
    if (step === "proposals" && request?.status === "ACCEPTED") setStep("tracking");
  }, [step, request?.status]);

  // The emergency numbers, from CONFIGURATION: the deployment's EMERGENCY_NUMBERS, served by
  // `GET /v1/emergency-numbers` (AGENTS.md §6). They are never hard-coded here — a wrong 14 is the
  // worst bug in the product, and an operator who corrects the digits must not have to rebuild an
  // app for the driver to dial the right number.
  const [numbers, setNumbers] = useState<readonly EmergencyNumberEntry[]>([]);

  useEffect(() => {
    // Cancelled on unmount: the fetch below must not write to a component that is gone. Written as
    // a mutable object rather than a bare `let` so the closure reads a field (which the linter can
    // see change) rather than a binding it can prove never changes.
    const cancelled = { value: false };
    const CACHE_KEY = "roadhelp.emergencyNumbers.v1";
    // The cached copy first, so the list is on screen (and dialable) before the network answers.
    try {
      const raw = window.localStorage.getItem(CACHE_KEY);
      const cached = raw === null ? null : (JSON.parse(raw) as unknown);
      if (Array.isArray(cached)) setNumbers(cached as EmergencyNumberEntry[]);
    } catch {
      // A corrupt cache is nothing to stop for: the fetch below replaces it.
    }
    void (async () => {
      try {
        const fetched = await emergencyNumbers();
        if (cancelled.value) return;
        setNumbers(fetched);
        window.localStorage.setItem(CACHE_KEY, JSON.stringify(fetched));
      } catch {
        // No network and no cache: the list is empty rather than wrong. The SOS anchor — which is
        // the number the API configured — is still dialable, and the app does not invent digits.
      }
    })();
    return () => {
      cancelled.value = true;
    };
  }, []);

  // The label is the configured one, in the active language: the API returns both, so a driver who
  // switches to French reads the French label for the configured number rather than the deployment's
  // default language — and a service the platform adds later needs no client release.
  // The UI's type wants a resolved `label`; the entry carries the two languages. Building that
  // object is the only place the client resolves a string, and it resolves it from CONFIGURATION.
  const labelled: readonly EmergencyNumber[] = numbers.map((number) => ({
    label: locale === "ar" ? number.labelAr : number.labelFr,
    phone: number.phone,
    telUrl: number.telUrl,
  }));

  // The SOS dial anchor is the first configured number — usually the Protection Civile — and the
  // same `tel:` URL the API hands out. When nothing has loaded it is ABSENT, not a guessed number:
  // AGENTS.md §6 makes the digits the deployment's, so a `tel:14` fallback would re-introduce by
  // hand the very number an operator can correct, and a wrong 14 is the worst bug in the product.
  // What keeps the button present with no network is the offline cache below, not a constant.
  const emergencyCall = numbers[0]?.telUrl ?? null;

  const sosSms = smsLink(t("sos.smsBody", { location: t("sos.locationUnknown") }));

  /** Ask the server for the price. The client never computes it. */
  const fetchPrice = useCallback(async (current: Draft): Promise<PriceSnapshot> => {
    // ONE idempotency key for the whole journey: the quote POST and the confirm POST both carry
    // `current.idempotencyKey`, so the server sees ONE request rather than two. A throwaway key
    // here would create an orphan row that nobody confirms, and the snapshot the driver saw would
    // not be the snapshot that is dispatched — the server's own dedupe is what makes them the same.
    const record = await createRequest(
      {
        problemType: current.problemType ?? "OTHER",
        vehicleClass: current.vehicleClass ?? "CITADINE",
        pickup: current.pickup ?? { lat: 0, lng: 0 },
        pickupManual: current.pickupManual,
        destination: current.destination ?? undefined,
      },
      current.idempotencyKey,
    );
    return record.price ?? { totalMinor: 0, currency: "DZD", distanceMeters: 0, capApplied: false };
  }, []);

  async function goToPrice(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setPrice(await fetchPrice(draft));
      setStep("price");
    } catch (cause) {
      // A 401 is the app's cue to ask for a session, not a failure to report: the price is still
      // waiting on the server once the driver has one. The refused action is remembered so signing in
      // continues the flow instead of dropping the driver back at the first step.
      if (cause instanceof ApiError && cause.status === 401) {
        setRetry(() => () => void goToPrice());
      } else {
        setError(cause instanceof Error ? cause.message : t("error.generic"));
      }
    } finally {
      setBusy(false);
    }
  }

  /** Confirm: queue it (so it survives the network), then try to send it now. */
  async function confirm(): Promise<void> {
    // The same key the quote POST carried, minted once when the driver reached the location step.
    // The server's idempotency answers a replay with the row it already has — including the same
    // price — so a retry after a dead connection cannot send a second provider.
    const key = draft.idempotencyKey;
    const queued: QueuedRequest = {
      key,
      problemType: draft.problemType ?? "OTHER",
      vehicleClass: draft.vehicleClass ?? "CITADINE",
      pickup: draft.pickup ?? { lat: 0, lng: 0 },
      pickupManual: draft.pickupManual,
      destination: draft.destination ?? undefined,
      queuedAt: new Date().toISOString(),
      attempts: 0,
    };
    setQueue(enqueue(queued));
    setBusy(true);
    setError(null);
    try {
      const created = await createRequest(
        {
          problemType: queued.problemType as ProblemType,
          vehicleClass: queued.vehicleClass as VehicleClass,
          pickup: queued.pickup,
          pickupManual: queued.pickupManual,
          destination: queued.destination,
        },
        key,
      );
      setRequest(created);
      // The server agrees the request exists: it is no longer waiting in the queue.
      setQueue(await flushQueue());
      await confirmRequest(created.id);
      setRequest(await readRequest(created.id));
      setSelectionKey(mintIdempotencyKey());
      setStep("proposals");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        // The request was NOT created: without a session the queue holds it locally and the server
        // has no row, so telling the driver "we're offline" would be a lie about what happened. The
        // auth panel is the honest answer, and the queued copy is sent by the queue flusher once
        // there is a session to send it with.
        setRetry(() => () => void confirm());
      } else {
        // The request is safely queued. The driver is told the truth rather than a failure.
        setError(t("tracking.offline"));
        setStep("tracking");
      }
    } finally {
      setBusy(false);
    }
  }

  const reset = (): void => {
    // A NEW key per flow: sharing one forever would make every later flow a replay of the first,
    // which is how a driver ends up confirming a request they did not make.
    setDraft({ ...EMPTY_DRAFT, idempotencyKey: mintIdempotencyKey() });
    setPrice(null);
    setRequest(null);
    setRating(0);
    setStep("problem");
  };

  // The public trip page, after every hook above (the Rules of Hooks: a route change must not change
  // which hooks run, and a recipient who navigates back must not crash the app for having rendered
  // the trip page first).
  if (route.kind === "trip") {
    return (
      <div className="app">
        <header className="app__header">
          {/* The BRAND is not the page's heading on this route: the trip page owns the only `h1`.
              Two level-1 headings on one page is an accessibility defect, and Playwright's strict
              locator refused it — which is how a duplicated heading gets found rather than shipped. */}
          <span className="app__title">{t("app.title")}</span>
          <LanguageSwitcher locale={locale} onLocaleChange={onLocaleChange} />
        </header>
        <TripPage token={route.token} locale={locale} t={t} />
      </div>
    );
  }

  return (
    <div className="app">
      <header className="app__header">
        <h1 className="app__title">{t("app.title")}</h1>
        <LanguageSwitcher locale={locale} onLocaleChange={onLocaleChange} />
      </header>

      {/* The SOS action and the emergency list: both work with no network, no JavaScript, no API. */}
      <section className="app__sos" aria-label={t("sos.button")}>
        <a className="sos__button" href={sosSms} data-testid="sos-button">
          {t("sos.button")}
        </a>
        {emergencyCall === null ? null : (
          <a
            className="sos__call"
            href={emergencyCall}
            aria-label={`${t("sos.button")} ${numbers[0]?.phone ?? ""}`}
          >
            {numbers[0]?.phone}
          </a>
        )}
      </section>

      {/*
      The session. The panel replaces the flow while the driver signs in — a 401 is a request for the
      one thing the app is missing, not an error to report (KL-37) — and the badge shows the masked
      phone once they have one. Neither is a gate in front of the SOS anchor above it: the emergency
      action must work for a driver who has never logged in (AGENTS.md §6).
    */}
      {retry === null ? (
        session.status === "signedIn" && session.phone !== null ? (
          <SessionBadge
            phone={session.phone}
            locale={locale}
            t={t}
            onSignOut={() => void signOut()}
          />
        ) : null
      ) : (
        <AuthPanel
          locale={locale}
          t={t}
          onSignedIn={() => {
            // The panel is only rendered when an action is waiting, so the narrowed value is there.
            // The retry runs BEFORE the state settles, so the driver's own tap is what continues the
            // flow rather than a silent automatic one they did not ask for.
            const pending = retry;
            setRetry(null);
            pending();
          }}
        />
      )}

      {queue.length > 0 && (
        <section className="app__queue" aria-live="polite">
          <p>{t("queue.count", { count: String(queue.length) })}</p>
          <button type="button" onClick={() => void flush()} disabled={busy}>
            {busy ? t("queue.retrying") : t("queue.retry")}
          </button>
        </section>
      )}

      {error !== null && (
        <p className="app__error" role="alert">
          {error}
        </p>
      )}

      <main className="app__main">
        {step === "problem" && (
          <ChoiceStep
            title={t("flow.step.problem")}
            options={PROBLEM_TYPES.map((value) => ({ value, label: t(`problem.${value}`) }))}
            onPick={(value) => {
              setDraft({ ...draft, problemType: value as ProblemType });
              setStep("vehicle");
            }}
          />
        )}

        {step === "vehicle" && (
          <ChoiceStep
            title={t("flow.step.vehicle")}
            options={VEHICLE_CLASSES.map((value) => ({ value, label: t(`vehicle.${value}`) }))}
            onPick={(value) => {
              setDraft({ ...draft, vehicleClass: value as VehicleClass });
              setStep("location");
            }}
          />
        )}

        {step === "location" && (
          <LocationStep
            draft={draft}
            onChange={(pickup, manual) => setDraft({ ...draft, pickup, pickupManual: manual })}
            onNext={() => setStep("destination")}
            t={t}
          />
        )}

        {step === "destination" && (
          <DestinationStep
            draft={draft}
            onChange={(destination) => setDraft({ ...draft, destination })}
            onNext={() => void goToPrice()}
            onBack={() => setStep("location")}
            t={t}
          />
        )}

        {step === "price" && price !== null && (
          <section className="step" aria-labelledby="price-title">
            <h2 id="price-title">{t("flow.step.price")}</h2>
            {/* The server's number, shown BEFORE anything is dispatched. */}
            <p className="price" data-testid="price">
              {formatMoney(price.totalMinor, price.currency, locale)}
            </p>
            <p className="price__note">{t("price.fixedNote")}</p>
            {price.capApplied && <p className="price__cap">{t("price.capApplied")}</p>}
            <button type="button" onClick={() => void confirm()} disabled={busy}>
              {busy ? t("common.loading") : t("price.confirm")}
            </button>
          </section>
        )}

        {step === "proposals" && (
          <ProposalsStep
            board={board}
            locale={locale}
            t={t}
            busy={proposalBusy}
            error={proposalError}
            onSelect={async (proposal) => {
              if (request === null) return;
              setProposalBusy(true);
              setProposalError(null);
              try {
                await selectProposal(request.id, proposal.proposalId, selectionKey);
                setRequest(await readRequest(request.id));
                setStep("tracking");
              } catch (cause) {
                setProposalError(
                  cause instanceof ApiError && cause.status === 409
                    ? t("proposals.taken")
                    : t("error.generic"),
                );
              } finally {
                setProposalBusy(false);
              }
            }}
            onBudget={async (maxBudgetDzd) => {
              if (request === null) return;
              setProposalBusy(true);
              setProposalError(null);
              try {
                await setBudget(request.id, maxBudgetDzd);
                const fresh = await readProposals(request.id);
                setBoard(fresh);
                if (fresh.status === "ACCEPTED") {
                  setRequest(await readRequest(request.id));
                  setStep("tracking");
                }
              } catch {
                setProposalError(t("error.generic"));
              } finally {
                setProposalBusy(false);
              }
            }}
            onDeclineAll={async (widenSearch) => {
              if (request === null) return;
              setProposalBusy(true);
              setProposalError(null);
              try {
                await declineAllProposals(request.id, widenSearch);
                const fresh = await readProposals(request.id);
                setBoard(fresh);
                setSelectionKey(mintIdempotencyKey());
              } catch {
                setProposalError(t("error.generic"));
              } finally {
                setProposalBusy(false);
              }
            }}
            // The fee rules live on the tracking screen, where cancelling is a two-step decision.
            // This button opens that screen; it does not cancel behind the driver's back.
            onCancel={() => setStep("tracking")}
          />
        )}

        {step === "tracking" && (
          <TrackingStep
            request={request}
            tracking={tracking}
            t={t}
            locale={locale}
            emergencyCall={
              emergencyCall === null
                ? null
                : { telUrl: emergencyCall, label: labelled[0]?.label ?? "" }
            }
            onCancel={async () => {
              if (request === null) return;
              try {
                await cancelRequest(request.id, "FOUND_OWN_SOLUTION");
                // Re-read, so the timeline the driver sees after cancelling is the server's — and
                // the cancellation rules that travel with it now say "not cancellable", which is
                // what closes the confirmation panel.
                setRequest(await readRequest(request.id));
              } catch {
                setError(t("tracking.offline"));
              }
            }}
            onRate={async (stars: number) => {
              setRating(stars);
              if (request === null) return;
              try {
                await (await import("./api/client.js")).rateRequest(request.id, stars, null);
              } catch {
                // A rating that could not be sent is not the driver's problem to solve twice.
              }
            }}
            rating={rating}
            onDone={reset}
          />
        )}
      </main>

      <section className="app__emergency" aria-labelledby="emergency-title">
        <h2 id="emergency-title">{t("emergency.title")}</h2>
        <EmergencyNumbers numbers={labelled} onCall={reportEmergencyCall} />
      </section>
    </div>
  );
}

/**
 * `onCall` records an emergency escalation for the trust & safety pipeline (Phase 5).
 *
 * The event queue does not exist yet, so the escalation is dropped *loudly* — a console warning —
 * and never silently swallowed. The dial itself still works because it is a native `tel:` link that
 * never depended on this handler (AGENTS.md §6).
 */
function reportEmergencyCall(phone: string): void {
  console.warn(`[web-customer] emergency call escalation not recorded yet (phone: ${phone})`);
}

type Translator = (key: string, values?: Readonly<Record<string, string>>) => string;

interface ChoiceStepProps {
  readonly title: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onPick: (value: string) => void;
}

/** One choice per screen: big targets, one thumb, on a roadside. */
function ChoiceStep({ title, options, onPick }: ChoiceStepProps): ReactElement {
  return (
    <section className="step" aria-labelledby="step-title">
      <h2 id="step-title">{title}</h2>
      <ul className="choices">
        {options.map((option) => (
          <li key={option.value}>
            <button type="button" onClick={() => onPick(option.value)}>
              {option.label}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface LocationStepProps {
  readonly draft: Draft;
  readonly onChange: (pickup: GeoPoint, manual: boolean) => void;
  readonly onNext: () => void;
  readonly t: Translator;
}

/**
 * The location step: GPS, with the manual pin as a real fallback rather than an error.
 *
 * A driver in a tunnel, under a bridge, or with location permission denied must still be able to say
 * where they are, so the manual path is always available and never a lesser option.
 */
function LocationStep({ draft, onChange, onNext, t }: LocationStepProps): ReactElement {
  const [error, setError] = useState<string | null>(null);
  const [pinMode, setPinMode] = useState(false);
  const [manual, setManual] = useState("");

  function useGps(): void {
    // `in` rather than `=== undefined`: the DOM types say geolocation is always there, and a
    // browser on plain HTTP (or a locked-down one) proves otherwise at runtime.
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setError(t("location.noGps"));
      return;
    }
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        // Coarse by design: the server applies its own precision policy, and the client does not
        // pretend to more precision than dispatch needs (docs/SECURITY.md §5).
        onChange(
          {
            lat: Number(position.coords.latitude.toFixed(3)),
            lng: Number(position.coords.longitude.toFixed(3)),
          },
          false,
        );
      },
      () => setError(t("location.noGps")),
    );
  }

  return (
    <section className="step" aria-labelledby="step-title">
      <h2 id="step-title">{t("flow.step.location")}</h2>

      <Suspense fallback={<div className="map map--loading" style={{ height: 260 }} />}>
        <MapView
          t={t}
          pickup={draft.pickup ?? undefined}
          height={260}
          onMapClick={
            pinMode
              ? (point) =>
                  onChange(
                    { lat: Number(point.lat.toFixed(3)), lng: Number(point.lng.toFixed(3)) },
                    true,
                  )
              : undefined
          }
        />
      </Suspense>

      {pinMode && (
        <p className="step__hint" role="status">
          {t("location.hint")}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="step__error">
          {error}
        </p>
      )}
      {draft.pickup !== null && (
        <p data-testid="pickup">
          {t("location.pinned", {
            lat: draft.pickup.lat.toFixed(3),
            lng: draft.pickup.lng.toFixed(3),
          })}
          {draft.pickupManual ? ` (${t("location.manual")})` : ""}
        </p>
      )}

      <div className="step__actions">
        <button type="button" onClick={useGps}>
          {t("location.useGps")}
        </button>
        <button
          type="button"
          onClick={() => setPinMode((previous) => !previous)}
          aria-pressed={pinMode}
        >
          {t("location.manual")}
        </button>
        <button type="button" onClick={onNext} disabled={draft.pickup === null}>
          {t("common.next")}
        </button>
      </div>

      {/* The no-WebGL path: a driver whose browser cannot draw the map must still be able to say
          where they are, so the coordinates are typed by hand rather than being the only fallback. */}
      <form
        className="step__manual"
        onSubmit={(event) => {
          event.preventDefault();
          const [latText, lngText] = manual.split(",").map((part) => part.trim());
          const lat = Number(latText);
          const lng = Number(lngText);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            setError(t("location.manualInvalid"));
            return;
          }
          onChange({ lat: Number(lat.toFixed(3)), lng: Number(lng.toFixed(3)) }, true);
          setError(null);
        }}
      >
        <label htmlFor="pickup-coords">{t("location.manualLabel")}</label>
        <input
          id="pickup-coords"
          name="coords"
          placeholder="36.190, 5.410"
          value={manual}
          onChange={(event) => setManual(event.target.value)}
        />
        <button type="submit">{t("location.manualSubmit")}</button>
      </form>

      <p className="step__note">{t("location.coarse")}</p>
    </section>
  );
}

interface DestinationStepProps {
  readonly draft: Draft;
  readonly onChange: (destination: GeoPoint | null) => void;
  readonly onNext: () => void;
  readonly onBack: () => void;
  readonly t: Translator;
}

/**
 * The destination step.
 *
 * "No destination" is the common case for a tyre change or a jump start: the provider comes to the
 * driver. A tow needs one, and the driver can place the pin, pick a fuel station or pick a mechanic
 * from the directory — the same shape the API accepts, so a choice here is a choice everywhere.
 */
function DestinationStep({
  draft,
  onChange,
  onNext,
  onBack,
  t,
}: DestinationStepProps): ReactElement {
  return (
    <section className="step" aria-labelledby="step-title">
      <h2 id="step-title">{t("flow.step.destination")}</h2>
      <div className="step__actions">
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-pressed={draft.destination === null}
        >
          {t("destination.none")}
        </button>
        <button type="button" onClick={() => onChange({ lat: 36.19, lng: 5.41 })}>
          {t("destination.pin")}
        </button>
        <button type="button" onClick={onBack}>
          {t("common.back")}
        </button>
      </div>
      <Suspense fallback={<div className="map map--loading" style={{ height: 260 }} />}>
        <MapView
          t={t}
          pickup={draft.pickup ?? undefined}
          destination={draft.destination ?? undefined}
          height={260}
          onMapClick={(point) =>
            onChange({ lat: Number(point.lat.toFixed(3)), lng: Number(point.lng.toFixed(3)) })
          }
        />
      </Suspense>
      <button type="button" onClick={onNext} disabled={false}>
        {t("common.next")}
      </button>
    </section>
  );
}

interface ProposalsStepProps {
  readonly board: ProposalBoard | null;
  readonly locale: Locale;
  readonly t: Translator;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSelect: (proposal: OfferProposal) => Promise<void>;
  readonly onBudget: (maxBudgetDzd: number | null) => Promise<void>;
  readonly onDeclineAll: (widenSearch: boolean) => Promise<void>;
  readonly onCancel: () => void;
}

/**
 * The customer's selection screen.
 *
 * The reference price and the band come from the server; the proposals are the drivers' own prices.
 * The client adds no arithmetic: it formats what the API sent and posts the customer's choice.
 */
function ProposalsStep({
  board,
  locale,
  t,
  busy,
  error,
  onSelect,
  onBudget,
  onDeclineAll,
  onCancel,
}: ProposalsStepProps): ReactElement {
  const [budget, setBudget] = useState(
    board?.budgetMinor === null || board?.budgetMinor === undefined
      ? ""
      : String(Math.round(board.budgetMinor / 100)),
  );
  const parsedBudget = Number(budget);
  const budgetValid = budget.trim() === "" || (Number.isInteger(parsedBudget) && parsedBudget > 0);

  return (
    <section className="step" data-testid="proposals" aria-labelledby="proposals-title">
      <h2 id="proposals-title">{t("proposals.title")}</h2>
      {board === null ? (
        <p>{t("common.loading")}</p>
      ) : (
        <>
          <p className="price" data-testid="proposal-reference">
            {t("proposals.reference", {
              price: formatMoney(board.reference.totalMinor, board.reference.currency, locale),
            })}
          </p>
          {board.range.enforced ? (
            <p className="price__note" data-testid="proposal-range">
              {t("proposals.range", {
                min: formatMoney(board.range.minMinor, board.reference.currency, locale),
                max: formatMoney(board.range.maxMinor, board.reference.currency, locale),
              })}
            </p>
          ) : null}
          <p className="price__note" data-testid="proposal-one-only">
            {t("proposals.oneOnly")}
          </p>
          {board.marketAverage !== null && board.marketAverage.published ? (
            <>
              <p className="price__note" data-testid="proposal-average">
                {t("proposals.average", {
                  mean: formatMoney(
                    board.marketAverage.meanTotalMinor ?? 0,
                    board.reference.currency,
                    locale,
                  ),
                  median: formatMoney(
                    board.marketAverage.medianTotalMinor ?? 0,
                    board.reference.currency,
                    locale,
                  ),
                })}
              </p>
              {board.marketAverage.meanPerKmMinor !== null &&
              board.marketAverage.medianPerKmMinor !== null ? (
                <p className="price__note" data-testid="proposal-average-per-km">
                  {t("proposals.averagePerKm", {
                    mean: formatMoney(
                      board.marketAverage.meanPerKmMinor,
                      board.reference.currency,
                      locale,
                    ),
                    median: formatMoney(
                      board.marketAverage.medianPerKmMinor,
                      board.reference.currency,
                      locale,
                    ),
                  })}
                </p>
              ) : null}
            </>
          ) : (
            <p className="price__note" data-testid="proposal-average">
              {t("proposals.averageUnavailable")}
            </p>
          )}

          <form
            className="step__budget"
            onSubmit={(event) => {
              event.preventDefault();
              if (!budgetValid) return;
              void onBudget(budget.trim() === "" ? null : parsedBudget);
            }}
          >
            <label htmlFor="budget">{t("proposals.budget")}</label>
            <input
              id="budget"
              data-testid="proposal-budget"
              type="number"
              min="1"
              step="1"
              inputMode="numeric"
              value={budget}
              onChange={(event) => setBudget(event.target.value)}
              disabled={busy}
            />
            <button type="submit" disabled={busy || !budgetValid}>
              {busy ? t("common.loading") : t("proposals.budgetApply")}
            </button>
            <p className="price__note">{t("proposals.budgetHint")}</p>
          </form>

          {error === null ? null : (
            <p className="app__error" role="alert">
              {error}
            </p>
          )}

          {board.proposals.length === 0 ? (
            <p className="step__waiting" data-testid="proposal-waiting">
              {t("proposals.waiting")}
            </p>
          ) : (
            <>
              <ul className="proposals" aria-label={t("proposals.listLabel")}>
                {board.proposals.map((proposal) => {
                  const average =
                    board.marketAverage !== null && board.marketAverage.published
                      ? board.marketAverage.meanTotalMinor
                      : null;
                  return (
                    <li key={proposal.proposalId} className="proposal">
                      <p className="proposal__price">
                        {formatMoney(proposal.priceMinor, board.reference.currency, locale)}
                      </p>
                      <p
                        className="proposal__meta"
                        data-testid={`proposal-guidance-${proposal.proposalId}`}
                      >
                        {t("proposals.besideReference", {
                          price: formatMoney(
                            board.reference.totalMinor,
                            board.reference.currency,
                            locale,
                          ),
                        })}
                        {" · "}
                        {t("proposals.besideAverage", {
                          price:
                            average === null
                              ? t("proposals.averageUnavailableShort")
                              : formatMoney(average, board.reference.currency, locale),
                        })}
                      </p>
                      {proposal.highPriceWarning ? (
                        <p
                          className="proposal__warning"
                          data-testid={`proposal-warning-${proposal.proposalId}`}
                          role="status"
                        >
                          {t("proposals.highPriceWarning")}
                        </p>
                      ) : null}
                      <p className="proposal__meta">
                        {t("proposals.eta", {
                          minutes: String(Math.max(1, Math.ceil(proposal.etaSeconds / 60))),
                        })}
                        {" · "}
                        {proposal.provider.rating === null
                          ? t("proposals.newProvider")
                          : t("proposals.rating", {
                              rating: proposal.provider.rating.toFixed(1),
                            })}
                      </p>
                      <p className="proposal__meta">
                        {t(`providerClass.${proposal.provider.providerClass}`)} ·{" "}
                        {proposal.provider.name}
                      </p>
                      <button
                        type="button"
                        data-testid={`proposal-choose-${proposal.proposalId}`}
                        onClick={() => void onSelect(proposal)}
                        disabled={busy}
                      >
                        {t("proposals.choose")}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="step__decline-all">
                <button
                  type="button"
                  data-testid="proposal-decline-wait"
                  onClick={() => void onDeclineAll(false)}
                  disabled={busy}
                >
                  {t("proposals.declineWait")}
                </button>
                <button
                  type="button"
                  data-testid="proposal-decline-widen"
                  onClick={() => void onDeclineAll(true)}
                  disabled={busy}
                >
                  {t("proposals.declineWiden")}
                </button>
              </div>
            </>
          )}

          <button type="button" className="step__cancel" onClick={onCancel} disabled={busy}>
            {t("proposals.manage")}
          </button>
        </>
      )}
    </section>
  );
}

interface TrackingStepProps {
  readonly request: RequestRecord | null;
  readonly tracking: ReturnType<typeof useTracking>;
  readonly t: Translator;
  readonly onCancel: () => Promise<void> | void;
  readonly onRate: (stars: number) => Promise<void>;
  readonly rating: number;
  readonly onDone: () => void;
  readonly locale: Locale;
  /**
   * The emergency call this screen offers, from configuration (AGENTS.md §6).
   *
   * Null when no number has loaded — deliberately, so a screen cannot dial a number a developer
   * typed in. It reaches this component as a prop rather than being read here, because the state
   * that holds it lives in the app shell and this screen is a separate component.
   */
  readonly emergencyCall: { readonly telUrl: string; readonly label: string } | null;
}

/** The tracking screen: where the provider is, how long they need, and the buttons that matter. */
function TrackingStep({
  request,
  tracking,
  t,
  onCancel,
  onRate,
  rating,
  onDone,
  locale,
  emergencyCall,
}: TrackingStepProps): ReactElement {
  const status: RequestStatus = request?.status ?? "SEARCHING";
  const phase = tracking.phase;
  // The confirmation panel is a separate step on purpose: a single tap on "cancel" that spends a
  // driver's money is the failure this guards. It closes itself once the server says the request is
  // no longer cancellable, so a driver never argues with a rule that has already been applied.
  const [cancelRuleOpen, setCancelRuleOpen] = useState(false);
  const cancellable = request?.cancellation?.policy !== "not_cancellable";

  return (
    <section className="step" aria-labelledby="tracking-title">
      <h2 id="tracking-title">{t("flow.step.tracking")}</h2>
      <p data-testid="tracking-status">
        {phase === "done"
          ? t("tracking.done")
          : phase === "accepted"
            ? t("tracking.found")
            : t("tracking.waiting")}
      </p>
      {tracking.etaSeconds !== null && (
        <p>{t("tracking.eta", { minutes: String(Math.ceil(tracking.etaSeconds / 60)) })}</p>
      )}
      {!tracking.live && <p className="step__note">{t("tracking.offline")}</p>}

      <Suspense fallback={<div className="map map--loading" style={{ height: 280 }} />}>
        <MapView t={t} provider={tracking.providerPosition ?? undefined} height={280} />
      </Suspense>

      <ol className="timeline" aria-label={t("tracking.timeline")}>
        {(request?.timeline ?? []).map((entry, index) => (
          <li key={`${entry.to}-${String(index)}`}>
            {entry.from === null
              ? t(`status.${entry.to}`)
              : `${t(`status.${entry.from}`)} → ${t(`status.${entry.to}`)}`}
          </li>
        ))}
      </ol>

      <div className="step__actions">
        {/*
          The call button dials the first CONFIGURED emergency service and names it, so the driver
          knows which number they are about to use. It never dials a number this file typed in: the
          one that used to sit here (`tel:14`) was an emergency number under a label that reads as
          "call the provider" — a driver would have tapped it expecting the tow truck. A provider's
          own number is deliberately not on this screen (docs/SECURITY.md §3-I).
        */}
        {emergencyCall === null ? null : (
          <a className="button" href={emergencyCall.telUrl}>
            {t("tracking.call")} · {emergencyCall.label}
          </a>
        )}
        <button
          type="button"
          onClick={() => {
            // The share button mints a REAL trip link from the server, and opens it as an SMS: a
            // recipient who cannot open a browser still reads the link as text. When the mint fails
            // the app's own URL is the fallback, never a guessed one.
            void (async () => {
              const url = request === null ? null : await shareLink(request.id);
              // The body is a catalog sentence in the driver's own language (AGENTS.md §8), with the
              // link substituted: a French-speaking recipient is not sent Arabic, and vice versa.
              window.open(
                smsLink(t("tracking.shareSms", { url: url ?? window.location.href })),
                "_self",
              );
            })();
          }}
        >
          {t("tracking.share")}
        </button>
        {status === "DONE" ? (
          <>
            <p>{t("rate.title")}</p>
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                aria-pressed={rating === star}
                onClick={() => void onRate(star)}
              >
                {star}
              </button>
            ))}
            {rating > 0 && <p>{t("rate.thanks")}</p>}
            <button type="button" onClick={onDone}>
              {t("common.close")}
            </button>
          </>
        ) : cancelRuleOpen && cancellable ? (
          // The rules, before the action: what this cancellation costs, decided by the tariff and
          // carried by the request itself (docs/API-DESIGN.md §3). A driver who cancels inside the
          // grace window is told it is free, and one who cancels after it is told the number —
          // never a surprise charge afterwards.
          <div className="step__cancel" role="group" aria-label={t("cancel.title")}>
            <p data-testid="cancel-rule">
              {request?.cancellation === undefined
                ? ""
                : request.cancellation.policy === "fee_applies"
                  ? t("cancel.fee", {
                      fee: formatMoney(
                        request.cancellation.feeMinor,
                        request.cancellation.currency,
                        locale,
                      ),
                    })
                  : t("cancel.free")}
            </p>
            <button type="button" onClick={() => void onCancel()}>
              {t("cancel.confirm")}
            </button>
            <button type="button" onClick={() => setCancelRuleOpen(false)}>
              {t("cancel.keep")}
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setCancelRuleOpen(true)}>
            {t("tracking.cancel")}
          </button>
        )}
      </div>
    </section>
  );
}
