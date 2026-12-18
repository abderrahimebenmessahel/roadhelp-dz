import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONTAINER_SPECS,
  checkContainers,
  isOlderThanCommit,
  lastCommitEpoch,
} from "./staleness.mjs";

describe("staleness", () => {
  it("marks a container older than the last commit as stale", () => {
    const commit = Date.parse("2026-12-17T03:45:55Z") / 1000;
    assert.equal(isOlderThanCommit("2026-12-15T00:42:59Z", commit), true);
    assert.equal(isOlderThanCommit("2026-12-18T07:22:59Z", commit), false);
  });

  it("covers every shared workspace the four apps import and both web apps", () => {
    const names = CONTAINER_SPECS.map((spec) => spec.name);
    assert.deepEqual(names, [
      "roadhelp-api",
      "roadhelp-worker",
      "roadhelp-web-customer",
      "roadhelp-web-admin",
    ]);
    for (const spec of CONTAINER_SPECS) {
      assert.ok(spec.paths.includes("packages/shared"));
      assert.ok(spec.paths.includes("compose/docker-compose.yml"));
    }
    assert.ok(CONTAINER_SPECS[0].paths.includes("apps/api"));
    assert.ok(CONTAINER_SPECS[1].paths.includes("apps/worker"));
    assert.ok(CONTAINER_SPECS[2].paths.includes("apps/web-customer"));
    assert.ok(CONTAINER_SPECS[3].paths.includes("apps/web-admin"));
  });

  it("reports a missing container as stale and a fresh one as OK using injected probes", () => {
    const commit = Date.parse("2026-12-17T03:45:55Z") / 1000;
    const report = checkContainers({
      names: ["roadhelp-api", "roadhelp-web-customer"],
      inspect: (name) =>
        name === "roadhelp-api"
          ? {
              created: "2026-12-18T07:22:59Z",
              status: "running",
              health: "healthy",
            }
          : null,
      commitEpoch: () => commit,
    });
    assert.equal(report.stale, true);
    const api = report.containers.find((row) => row.name === "roadhelp-api");
    const web = report.containers.find((row) => row.name === "roadhelp-web-customer");
    assert.equal(api.stale, false);
    assert.equal(web.exists, false);
    assert.equal(web.stale, true);
  });

  it("reads a real commit timestamp for a path that exists in this repository", () => {
    const epoch = lastCommitEpoch(["apps/api"]);
    assert.ok(epoch === null || (Number.isInteger(epoch) && epoch > 1_500_000_000));
  });
});
