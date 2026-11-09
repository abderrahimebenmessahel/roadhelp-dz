/**
 * Message-catalog keys.
 *
 * The API returns these keys (not sentences) wherever a label is client-visible, so Arabic and French
 * come from the client's own catalog and the API never emits a hard-coded display string
 * (docs/API-DESIGN.md §1, AGENTS.md §8).
 */

export const MESSAGE_KEYS = [
  // Problem types
  "problem.FLAT_TYRE",
  "problem.BATTERY_DEAD",
  "problem.OUT_OF_FUEL",
  "problem.ACCIDENT",
  "problem.ENGINE",
  "problem.LOCKED_OUT",
  "problem.UNKNOWN",
  "problem.OTHER",
  // Vehicle classes
  "vehicle.MOTORBIKE",
  "vehicle.CITADINE",
  "vehicle.BERLINE",
  "vehicle.SUV_4X4",
  "vehicle.UTILITAIRE",
  "vehicle.POIDS_LOURD",
  // Request states
  "status.DRAFT",
  "status.PENDING_PRICING",
  "status.AWAITING_CONFIRMATION",
  "status.SEARCHING",
  "status.OFFERED",
  "status.ACCEPTED",
  "status.EN_ROUTE",
  "status.ARRIVED",
  "status.LOADING",
  "status.IN_PROGRESS",
  "status.DONE",
  "status.CANCELLED",
  "status.DISPUTED",
  "status.RESOLVED",
  // Fare breakdown
  "fare.base",
  "fare.distance",
  "fare.vehicle_class",
  "fare.minimum_applied",
  "fare.cap_applied",
  "surcharge.night",
  "surcharge.remote",
  // Cancellation
  "cancel.free_before_confirm",
  "cancel.free_within_grace_window",
  "cancel.fee_applies",
  "cancel.not_cancellable",
  // Diagnostics
  "diagnostic.q_engine_start",
  "diagnostic.q_lights",
  "diagnostic.q_fuel_level",
  "diagnostic.q_collision",
  "diagnostic.q_tyre",
  "diagnostic.q_keys",
  "diagnostic.q_smoke",
  "diagnostic.q_vehicle_not_drivable",
  "diagnostic.q_tyre_location",
  "diagnostic.q_fuel_type",
  "diagnostic.q_engine_where",
  "diagnostic.q_warning_lights",
  // Diagnostic answer options (one per button in the question tree)
  "diagnostic.opt_wont_start",
  "diagnostic.opt_starts_no_move",
  "diagnostic.opt_runs_fine",
  "diagnostic.opt_lights_dim",
  "diagnostic.opt_lights_normal",
  "diagnostic.opt_gauge_empty",
  "diagnostic.opt_gauge_normal",
  "diagnostic.opt_ran_out",
  "diagnostic.opt_collision",
  "diagnostic.opt_no_collision",
  "diagnostic.opt_injury",
  "diagnostic.opt_tyre_flat",
  "diagnostic.opt_hole_or_nail",
  "diagnostic.opt_tyre_fine",
  "diagnostic.opt_keys_inside",
  "diagnostic.opt_vehicle_locked",
  "diagnostic.opt_keys_in_hand",
  "diagnostic.opt_smoke",
  "diagnostic.opt_warning_light",
  "diagnostic.opt_no_smoke",
  "diagnostic.opt_not_drivable",
  "diagnostic.opt_drivable",
  "diagnostic.opt_spare_available",
  "diagnostic.opt_no_spare",
  "diagnostic.opt_fuel_essence",
  "diagnostic.opt_fuel_gasoil",
  "diagnostic.opt_roadside_open",
  "diagnostic.opt_roadside_no_space",
  "diagnostic.opt_no_warning_light",
  // Emergency numbers
  "emergency.protection_civile",
  "emergency.gendarmerie",
  "emergency.police",
  "emergency.samu",
] as const;

export type MessageKey = (typeof MESSAGE_KEYS)[number];
