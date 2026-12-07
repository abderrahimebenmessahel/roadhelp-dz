/**
 * The tabs, in the order a provider reaches for them.
 *
 * This lives outside `App.tsx` so the message-catalogue test can walk the list without importing
 * React Native: a tab whose `tab.<name>` key is missing is a crash at render time, and the test that
 * would catch it must not need a renderer. Waiting points comes last: it is a question about the NEXT
 * job, and a provider looks at it when this one is done.
 */

export const TABS = ["status", "offers", "job", "money", "waiting"] as const;

export type Tab = (typeof TABS)[number];
