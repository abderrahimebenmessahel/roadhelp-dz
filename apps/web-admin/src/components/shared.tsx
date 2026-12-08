/**
 * Small shared primitives for the dashboard screens.
 *
 * `useAsync` keeps every screen's four states (loading, data, empty, failed) in one place, with the
 * stale-response guard that a tab switch needs: a slow answer for the previous screen must not paint
 * over the current one.
 */

import { useCallback, useEffect, useRef, useState } from "react";

export interface AsyncState<T> {
  readonly data: T | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly reload: () => void;
}

export function useAsync<T>(loader: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void loaderRef
      .current()
      .then((value) => {
        if (!cancelled) setData(value);
      })
      .catch(() => {
        if (!cancelled) setError("load");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // The caller's dependencies decide a refetch; `tick` is `reload()`.
  }, [...deps, tick]);

  const reload = useCallback(() => {
    setTick((current) => current + 1);
  }, []);

  return { data, loading, error, reload };
}

/** A labelled numeric field, used by the tariff form. */
export function NumberField(props: {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly min?: number;
}): React.ReactElement {
  return (
    <p className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="number"
        inputMode="numeric"
        min={props.min ?? 0}
        value={props.value}
        onChange={(event) => {
          const next = Number(event.target.value);
          props.onChange(Number.isFinite(next) ? next : 0);
        }}
      />
    </p>
  );
}

/** A labelled text field. */
export function TextField(props: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly type?: "text" | "tel" | "password";
  readonly required?: boolean;
}): React.ReactElement {
  return (
    <p className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type={props.type ?? "text"}
        value={props.value}
        required={props.required ?? false}
        autoComplete="off"
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      />
    </p>
  );
}
