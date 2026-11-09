/**
 * Vitest setup for the component tests.
 *
 * The `/vitest` entry point is the one that matters: with `globals: false` there is no ambient
 * `expect`, so the plain `@testing-library/jest-dom` entry (which extends the global Jest `expect`)
 * would register its matchers on an object nobody imports. This entry extends the `expect` that
 * `vitest` itself exports, which is what the tests import.
 */
import "@testing-library/jest-dom/vitest";
