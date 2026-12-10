/**
 * Calling the customer.
 *
 * WHAT THESE GUARD:
 *
 *  - the number is read from the API at press time (never cached, never passed in);
 *  - the dialer receives a `tel:` URI with the E.164 number intact;
 *  - a failed read and a failed open both answer "failed", so the screen can say one sentence.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "./session";
import { callCustomer, telUrl } from "./contact";

vi.mock("./session", () => ({ apiRequest: vi.fn() }));

const mockApiRequest = apiRequest as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockApiRequest.mockReset();
});

describe("callCustomer", () => {
  it("reads the number and opens the dialer with a tel URI", async () => {
    const readJobCustomerContact = vi.fn(() => Promise.resolve({ phone: "+213555000001" }));
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(call({ readJobCustomerContact })),
    );
    const openURL = vi.fn(() => Promise.resolve(true));

    await expect(callCustomer("req-1", { openURL })).resolves.toBe("opened");

    expect(readJobCustomerContact).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith("tel:+213555000001");
  });

  it("reads again on the next press: the number is not cached", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({ readJobCustomerContact: () => Promise.resolve({ phone: "+213555000001" }) }),
      ),
    );
    const openURL = vi.fn(() => Promise.resolve(true));

    await callCustomer("req-1", { openURL });
    await callCustomer("req-1", { openURL });

    expect(mockApiRequest).toHaveBeenCalledTimes(2);
  });

  it("reports failure when the API refuses (not the holder, or offline)", async () => {
    mockApiRequest.mockImplementation(() => Promise.reject(new Error("forbidden")));
    const openURL = vi.fn(() => Promise.resolve(true));

    await expect(callCustomer("req-1", { openURL })).resolves.toBe("failed");
    expect(openURL).not.toHaveBeenCalled();
  });

  it("reports failure when no dialer opens the URI", async () => {
    mockApiRequest.mockImplementation((call: (api: unknown) => unknown) =>
      Promise.resolve(
        call({ readJobCustomerContact: () => Promise.resolve({ phone: "+213555000001" }) }),
      ),
    );
    const openURL = vi.fn(() => Promise.reject(new Error("no dialer")));

    await expect(callCustomer("req-1", { openURL })).resolves.toBe("failed");
  });
});

describe("telUrl", () => {
  it("keeps the country code and the plus", () => {
    expect(telUrl("+213555000001")).toBe("tel:+213555000001");
  });
});
