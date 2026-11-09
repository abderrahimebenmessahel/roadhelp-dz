# ADR-0013: Expo (React Native) for the provider app

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

Providers (tow trucks, mobile mechanics, vulcanisateurs) accept jobs across a shift, need background
location while online, upload documents, and must receive offer pushes. An installable app is
required — a browser tab cannot reliably hold a background location session.

## Decision

- **Expo** (managed workflow, React Native) for `apps/mobile-provider`.
- **`expo-location` with background permission** while the provider is online or on a job, with a
  battery-aware sampling policy (coarse when idle, fine when en route).
- **Push via FCM** (Android) and APNs where available, behind the push port.
- The app talks to the same API as the web clients and consumes the generated `packages/api-client`.
- It shares `packages/ui` primitives and `packages/shared` rules, so a provider sees the same price
  and the same status wording as the customer.

## Consequences

- Expo adds a build toolchain (EAS for release builds) that requires an Expo account for production
  builds; local development builds need no account.
- Background location on Android requires a foreground service and user-visible justification; that UX
  copy is a Phase 4 deliverable and the permission is requested only when the provider goes online.
- iOS background location has stricter policy; Phase 4 records what is verified on a real device and
  what is not in `docs/KNOWN-LIMITS.md`.
