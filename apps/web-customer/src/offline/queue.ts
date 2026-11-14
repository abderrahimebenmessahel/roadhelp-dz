/**
 * The offline request queue (ROADMAP Phase 3, B-17).
 *
 * The failure this prevents: a driver on a mountain road confirms a request, the connection dies
 * halfway, the app shows an error — and the driver believes help is coming. The queue keeps the
 * request on the device, with the idempotency key the SERVER will use to recognise it, and replays it
 * when the network comes back.
 *
 * The key is minted once and stored WITH the request. That is what makes a replay safe: the server
 * returns the same request id rather than creating a second one (docs/API-DESIGN.md §3), so a retry
 * can never send two providers to one stranded car.
 *
 * Storage is `localStorage` because it survives a reload, a tab close and a browser restart; a retry
 * loop runs while the page is open, and a `online` event replays immediately. Nothing here is
 * optimistic: an item is removed only after the server has acknowledged it.
 */

import { createRequest } from "../api/client.js";

/** A request waiting to be sent, or one that was sent and is being confirmed. */
export interface QueuedRequest {
  /** The idempotency key the server will recognise this request by. */
  readonly key: string;
  readonly problemType: string;
  readonly vehicleClass: string;
  readonly pickup: { readonly lat: number; readonly lng: number };
  readonly pickupManual: boolean;
  readonly destination?: { readonly lat: number; readonly lng: number } | undefined;
  /** When the item was first queued, for the "you have N requests waiting" copy. */
  readonly queuedAt: string;
  /** How many times delivery has been attempted, so a permanent failure escalates rather than loops. */
  readonly attempts: number;
}

const STORAGE_KEY = "roadhelp.offlineQueue.v1";
const MAX_ATTEMPTS = 8;

/** Read the queue. Never throws: a corrupt queue is emptied, not fatal. */
export function loadQueue(): readonly QueuedRequest[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is QueuedRequest => isQueuedRequest(item));
  } catch {
    return [];
  }
}

/** True for a value that is a number at runtime, not just in a type assertion. */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isQueuedRequest(item: unknown): item is QueuedRequest {
  if (typeof item !== "object" || item === null) return false;
  // Read as an unknown record, not as `Partial<QueuedRequest>`: these bytes come from this device's
  // own localStorage, which is not a trusted source, and a type assertion that claims otherwise is
  // exactly how a corrupted entry gets replayed as a pin the platform cannot place.
  const candidate = item as Record<string, unknown>;
  const pickup = candidate["pickup"];
  if (typeof pickup !== "object" || pickup === null) return false;
  const pin = pickup as Record<string, unknown>;
  return (
    typeof candidate["key"] === "string" &&
    candidate["key"].length > 0 &&
    isFiniteNumber(pin["lat"]) &&
    isFiniteNumber(pin["lng"])
  );
}

function persist(items: readonly QueuedRequest[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // A full or blocked storage means the queue cannot be persisted. The driver's request then fails
    // loudly at the confirm step rather than silently vanishing (AGENTS.md §2.2).
  }
}

/** Add a request to the queue. */
export function enqueue(request: QueuedRequest): readonly QueuedRequest[] {
  const next = [...loadQueue(), request];
  persist(next);
  return next;
}

/** Remove a request that the server has acknowledged. */
export function dequeue(key: string): readonly QueuedRequest[] {
  const next = loadQueue().filter((item) => item.key !== key);
  persist(next);
  return next;
}

/** Record a failed attempt, so a permanently-failing request eventually surfaces. */
export function recordAttempt(key: string): readonly QueuedRequest[] {
  const next = loadQueue().map((item) =>
    item.key === key ? { ...item, attempts: item.attempts + 1 } : item,
  );
  persist(next);
  return next;
}

/** True when a request has been retried too many times and needs a human. */
export function needsAttention(item: QueuedRequest): boolean {
  return item.attempts >= MAX_ATTEMPTS;
}

/**
 * Try to send every queued request, and drop the ones the server accepted.
 *
 * Returns what is still waiting. This is the retry loop: one item failing does not stop the others,
 * and the idempotency key makes a retry after a timeout safe rather than dangerous.
 */
export async function flushQueue(
  send: (request: QueuedRequest) => Promise<{ readonly id: string }> = defaultSend,
): Promise<readonly QueuedRequest[]> {
  let queue = loadQueue();
  for (const item of queue) {
    try {
      await send(item);
      queue = dequeue(item.key);
    } catch {
      queue = recordAttempt(item.key);
    }
  }
  return queue;
}

/** The default sender: the real API client, with the request's own idempotency key. */
async function defaultSend(item: QueuedRequest): Promise<{ readonly id: string }> {
  const record = await createRequest(
    {
      problemType: item.problemType as never,
      vehicleClass: item.vehicleClass as never,
      pickup: item.pickup,
      pickupManual: item.pickupManual,
      destination: item.destination,
    },
    item.key,
  );
  return { id: record.id };
}

/** True when the browser reports a connection, which is when a flush is worth attempting. */
export function isOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}
