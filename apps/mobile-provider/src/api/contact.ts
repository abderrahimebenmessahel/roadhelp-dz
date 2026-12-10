/**
 * Calling the customer, for the provider holding the job.
 *
 * THE PRIVACY RULE (docs/SECURITY.md §3-I, docs/ASSUMPTIONS.md): no route returns a customer's phone
 * number to a provider EXCEPT `GET /providers/me/jobs/{id}/customer-contact`, which requires an
 * ACCEPTED offer held by the caller on a job still in progress. That is the same authorisation
 * `PATCH .../status` uses, and the server logs the read. The app therefore:
 *
 *  1. asks the API when the button is pressed (never at job start, never cached);
 *  2. opens `tel:` with the number it got;
 *  3. forgets the number — it is a local variable, not state.
 *
 * `tel:` is a native URI: it needs no network and no package-visibility entry, which is why it works
 * where `canOpenURL` on a custom scheme did not (see `navigation.ts`).
 */

import { apiRequest } from "./session";

/** The opener shape `Linking` satisfies, so a test can pass a mock. */
export interface DialerOpener {
  openURL(url: string): Promise<unknown>;
}

/** What happened, so the screen can show a visible message when the call cannot be placed. */
export type CallOutcome = "opened" | "failed";

/** A `tel:` URI. A leading `+` is valid and keeps the country code intact. */
export function telUrl(phone: string): string {
  return `tel:${phone}`;
}

/**
 * Read the customer's number from the API and open the dialer.
 *
 * A failed READ and a failed OPEN both return "failed": the provider needs one sentence ("could not
 * call"), and which of the two legs broke is a server-side detail. The number is not returned or
 * kept, so a caller cannot accidentally log or display it.
 */
export async function callCustomer(requestId: string, opener: DialerOpener): Promise<CallOutcome> {
  try {
    const contact = await apiRequest((api) => api.readJobCustomerContact(requestId));
    await opener.openURL(telUrl(contact.phone));
    return "opened";
  } catch {
    return "failed";
  }
}
