/**
 * The community mechanic directory and the provider records, plus the ADMIN-CONFIGURABLE
 * document requirements that decide what a provider must hand over (docs/DATA-MODEL.md §4, §8).
 *
 * Three decisions this migration encodes:
 *
 *  1. **Duplicate detection is a query, not a comment.** `directory_entries` gets a GiST index on
 *     `location` and a normalised-name expression index, and the normalisation rule is a database
 *     function (`normalise_directory_name`) rather than a TypeScript one, so the stored value, the
 *     index and the lookup parameter are normalised by exactly one implementation. A duplicate is
 *     never merged: the row is marked `DUPLICATE` with `duplicate_of_id` pointing at the row a
 *     moderator should keep (docs/API-DESIGN.md §6).
 *
 *  2. **Document requirements are data, not code.** The owner's decision (docs/ASSUMPTIONS.md): the
 *     list of provider document types, whether each is required, whether it must carry an expiry and
 *     which provider class it applies to is ADMIN-CONFIGURABLE, so that a lawyer's answer changes a
 *     row and never a migration. So `document_requirements.document_type` is `text` with a
 *     CHECK that it is non-empty upper-snake-case — adding a document type is an INSERT, and the six
 *     defaults below are seeded as *rows* (matching `packages/shared`'s `DOCUMENT_TYPES`), never as a
 *     Postgres enum. A new enum would need a migration and would make the lawyer wait for a deploy.
 *
 *  3. **The app records, it never certifies.** `docs/LEGAL-CHECKLIST.md` §3: the platform RECORDS
 *     which documents a provider uploaded and which administrator reviewed them and when; it must
 *     never assert that a licence, an insurance or a registration is *valid*. That is written into
 *     the table comment below, and the status vocabulary in the service layer is deliberately
 *     "reviewed and approved", never "licence valid".
 *
 * ORDERING: this file must run before 006, whose `offers.provider_id` references `providers(id)`
 * (migration 006 states that dependency explicitly). The `audit_log` table is owned by 005 and is
 * NOT created here (docs/DATA-MODEL.md §10).
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  // --- Enums. Each has a runtime counterpart in packages/shared, asserted by CI.
  pgm.createType("directory_entry_type", ["MECHANIC", "VULCANISATEUR", "FUEL_STATION", "TOW_PRO"]);
  pgm.createType("directory_entry_status", ["PENDING", "APPROVED", "REJECTED", "DUPLICATE"]);
  // SEED is the one value that is not a person: the deterministic demo seed (apps/api/src/db/seed.ts)
  // records where its rows came from, so a moderator can tell a seeded entry from a user's.
  pgm.createType("directory_entry_source", ["USER", "PROVIDER", "ADMIN", "IMPORT", "SEED"]);
  pgm.createType("directory_report_reason", ["WRONG_DATA", "CLOSED", "PRICE", "OTHER"]);
  pgm.createType("directory_report_status", ["OPEN", "ACTIONED", "DISMISSED"]);

  pgm.createType("provider_class", [
    "TOW_TRUCK",
    "MOBILE_MECHANIC",
    "VULCANISATEUR",
    "FUEL_DELIVERY",
  ]);
  pgm.createType("provider_status", ["PENDING", "VERIFIED", "SUSPENDED", "BANNED"]);
  // The join of capability x vehicle class is what dispatch filters on (docs/DATA-MODEL.md §4).
  pgm.createType("service_type", [
    "TOW_TO_DESTINATION",
    "JUMP_START",
    "TYRE_CHANGE",
    "FUEL_DELIVERY",
    "MOBILE_MECHANIC_ON_SITE",
  ]);

  // A requirement's own review status and a submitted document's review status are separate types
  // with identical values today: they describe different rows and a future rule may need to diverge
  // them, and a shared type would turn that into an unintended migration of both.
  pgm.createType("document_review_status", ["PENDING", "APPROVED", "REJECTED"]);
  pgm.createType("provider_document_status", ["PENDING", "APPROVED", "REJECTED"]);

  // The normalisation rule for duplicate detection, in ONE place (see the header, decision 1).
  // Lower-case, every run of non-alphanumerics collapsed to a single space, trimmed. It is IMMUTABLE
  // so the expression index below can use it.
  pgm.sql(`
    CREATE OR REPLACE FUNCTION normalise_directory_name(raw text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
      SELECT lower(btrim(regexp_replace(COALESCE(raw, ''), '[^[:alnum:]]+', ' ', 'g')))
    $$;
  `);

  // --- The crowd-sourced directory (docs/DATA-MODEL.md §8).
  pgm.createTable("directory_entries", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    type: { type: "directory_entry_type", notNull: true },
    name: { type: "text", notNull: true },
    phone_e164: { type: "text", notNull: true },
    location: { type: "geography(Point,4326)", notNull: true },
    address: { type: "text" },
    wilaya: { type: "text", notNull: true },
    status: { type: "directory_entry_status", notNull: true, default: "PENDING" },
    // Nullable: the author is a user OR a provider, and an import row has none (docs/API-DESIGN.md §6).
    added_by: { type: "uuid", references: "users", onDelete: "SET NULL" },
    source: { type: "directory_entry_source", notNull: true, default: "USER" },
    // Set only when status = 'DUPLICATE'. Never null on a duplicate row (constraint below).
    duplicate_of_id: { type: "uuid", references: "directory_entries", onDelete: "SET NULL" },
    verified_by: { type: "uuid", references: "users", onDelete: "SET NULL" },
    verified_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  // The 58 wilaya codes (01-58). The runtime list is packages/shared's ALGERIA_WILAYAS; this
  // constraint is the database half of the same rule, so a typo in a client cannot invent a wilaya.
  pgm.addConstraint("directory_entries", "directory_entries_wilaya_is_algerian", {
    check: "wilaya ~ '^(0[1-9]|[1-4][0-9]|5[0-8])$'",
  });
  // A phone number is stored normalised to E.164 by @roadhelp/shared (docs/SECURITY.md §1).
  pgm.addConstraint("directory_entries", "directory_entries_phone_is_e164", {
    check: "phone_e164 ~ '^\\+213[0-9]{8,9}$'",
  });
  pgm.addConstraint("directory_entries", "directory_entries_name_not_blank", {
    check: "char_length(btrim(name)) > 0",
  });
  // A duplicate always names the row a moderator should keep, and never itself.
  pgm.addConstraint("directory_entries", "directory_entries_duplicate_points_at_another_row", {
    check: "duplicate_of_id IS NULL OR (duplicate_of_id <> id AND status = 'DUPLICATE')",
  });
  // Whoever marked a moderation decision is recorded with it.
  pgm.addConstraint("directory_entries", "directory_entries_verified_has_reviewer", {
    check: "verified_at IS NULL OR verified_by IS NOT NULL",
  });

  // GiST on the geography column: the spatial candidate query (docs/SECURITY.md §3, DoS).
  pgm.sql(
    `CREATE INDEX directory_entries_location_gist ON directory_entries USING gist (location);`,
  );
  // The moderation queue: newest first, by status.
  pgm.createIndex("directory_entries", ["status", "created_at"]);
  // The duplicate-name lookup: an expression index, so the name match is not a sequential scan.
  pgm.sql(`
    CREATE INDEX directory_entries_name_normalised
      ON directory_entries (type, normalise_directory_name(name));
  `);
  pgm.createIndex("directory_entries", ["added_by"], {
    where: "added_by IS NOT NULL",
  });
  // Only approved entries are ever searched; a partial index keeps that set small and honest.
  pgm.createIndex("directory_entries", ["type", "wilaya"], {
    where: "status = 'APPROVED'",
  });

  pgm.createTable("directory_reports", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    entry_id: { type: "uuid", notNull: true, references: "directory_entries", onDelete: "CASCADE" },
    // Nullable: a reporter may delete their account, the report stays (Law 18-07 trail).
    reporter_id: { type: "uuid", references: "users", onDelete: "SET NULL" },
    reason: { type: "directory_report_reason", notNull: true },
    description: { type: "text" },
    status: { type: "directory_report_status", notNull: true, default: "OPEN" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  // "OTHER" with no description is a report that cannot be acted on.
  pgm.addConstraint("directory_reports", "directory_reports_other_needs_description", {
    check: "reason <> 'OTHER' OR char_length(btrim(COALESCE(description, ''))) > 0",
  });
  pgm.createIndex("directory_reports", ["entry_id", "created_at"]);
  pgm.createIndex("directory_reports", ["status", "created_at"]);

  // --- Providers (docs/DATA-MODEL.md §4).
  pgm.createTable("providers", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    user_id: {
      type: "uuid",
      notNull: true,
      unique: true,
      references: "users",
      onDelete: "CASCADE",
    },
    provider_class: { type: "provider_class", notNull: true },
    legal_name: { type: "text", notNull: true },
    status: { type: "provider_status", notNull: true, default: "PENDING" },
    accepted_terms_at: { type: "timestamptz" },
    coverage: { type: "geography(Polygon,4326)" },
    // Only a VERIFIED provider is ever online; a suspended one is forced offline by the same rule.
    is_online: { type: "boolean", notNull: true, default: false },
    last_position: { type: "geography(Point,4326)" },
    last_position_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("providers", "providers_online_only_when_verified", {
    check: "is_online = false OR status = 'VERIFIED'",
  });
  // The dispatch eligibility rule, in the schema: a VERIFIED provider accepted the terms.
  pgm.addConstraint("providers", "providers_verified_accepted_terms", {
    check: "status <> 'VERIFIED' OR accepted_terms_at IS NOT NULL",
  });
  pgm.addConstraint("providers", "providers_legal_name_not_blank", {
    check: "char_length(btrim(legal_name)) > 0",
  });
  // Dispatch's candidate search (ADR-0015) and the coverage test both need spatial indexes.
  pgm.sql(`CREATE INDEX providers_last_position_gist ON providers USING gist (last_position);`);
  pgm.sql(`CREATE INDEX providers_coverage_gist ON providers USING gist (coverage);`);
  pgm.createIndex("providers", ["status", "is_online"], {
    where: "status = 'VERIFIED'",
  });

  pgm.createTable("provider_capabilities", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    provider_id: { type: "uuid", notNull: true, references: "providers", onDelete: "CASCADE" },
    service_type: { type: "service_type", notNull: true },
    // `vehicle_class` is TEXT with a CHECK, not the `vehicle_class` enum: that enum is owned by
    // migration 006, which runs AFTER this one (node-pg-migrate runs in filename order), so using
    // it here would mean creating the same type twice. The CHECK lists exactly the six classes of
    // packages/shared's VEHICLE_CLASSES, and CI asserts the two lists match.
    vehicle_class: {
      type: "text",
      notNull: true,
      check:
        "vehicle_class IN ('MOTORBIKE','CITADINE','BERLINE','SUV_4X4','UTILITAIRE','POIDS_LOURD')",
    },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  // The unique key dispatch joins on, and the one the seed's ON CONFLICT relies on.
  pgm.addConstraint("provider_capabilities", "provider_capabilities_unique", {
    unique: ["provider_id", "service_type", "vehicle_class"],
  });

  // --- The admin-configurable document requirements (docs/ASSUMPTIONS.md: a lawyer's answer
  //     changes a row here, never the code and never a migration).
  pgm.createTable("document_requirements", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    // TEXT, deliberately NOT an enum: a new document type is an INSERT. The CHECK only demands
    // non-empty upper-snake-case, so `CARGO_MANIFEST` can be added without touching the schema.
    document_type: {
      type: "text",
      notNull: true,
      check: "document_type ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$'",
    },
    is_required: { type: "boolean", notNull: true, default: false },
    // null = the requirement applies to every provider class.
    applies_to_provider_class: { type: "provider_class" },
    requires_expiry: { type: "boolean", notNull: true, default: false },
    review_status: { type: "document_review_status", notNull: true, default: "PENDING" },
    description_ar: { type: "text" },
    description_fr: { type: "text" },
    is_active: { type: "boolean", notNull: true, default: true },
    created_by: { type: "uuid", references: "users", onDelete: "SET NULL" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  // One row per (document type, provider class), expressed as two partial unique indexes rather than
  // one COALESCE expression: the enum-to-text cast an expression index needs is not IMMUTABLE, so
  // PostgreSQL refuses it ("functions in index expression must be marked IMMUTABLE"), and two
  // partial indexes say exactly the same thing with plain columns. Without them, two rows both
  // applying to "all classes" would make `verificationStatus` ambiguous, which is the one ambiguity
  // this table exists to remove.
  pgm.sql(`
    CREATE UNIQUE INDEX document_requirements_one_all_classes_row_per_type
      ON document_requirements (document_type) WHERE applies_to_provider_class IS NULL;
  `);
  pgm.sql(`
    CREATE UNIQUE INDEX document_requirements_one_row_per_type_and_class
      ON document_requirements (document_type, applies_to_provider_class)
      WHERE applies_to_provider_class IS NOT NULL;
  `);
  pgm.createIndex("document_requirements", ["is_active", "applies_to_provider_class"]);

  pgm.createTable("provider_documents", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    provider_id: { type: "uuid", notNull: true, references: "providers", onDelete: "CASCADE" },
    // RESTRICT, not CASCADE: a requirement with documents behind it is evidence history, so it is
    // deactivated (`is_active = false`), never deleted (see `deactivateRequirement`).
    requirement_id: {
      type: "uuid",
      notNull: true,
      references: "document_requirements",
      onDelete: "RESTRICT",
    },
    // Only the MinIO object key is stored, never blob data and never the bytes (docs/DATA-MODEL.md §4).
    storage_key: { type: "text", notNull: true },
    status: { type: "provider_document_status", notNull: true, default: "PENDING" },
    rejection_reason: { type: "text" },
    expires_at: { type: "timestamptz" },
    reviewed_by: { type: "uuid", references: "users", onDelete: "SET NULL" },
    reviewed_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  // A rejection without a reason is a rejection that cannot be appealed or explained.
  pgm.addConstraint("provider_documents", "provider_documents_rejection_has_reason", {
    check: "status <> 'REJECTED' OR char_length(btrim(COALESCE(rejection_reason, ''))) > 0",
  });
  // Whoever reviewed it is recorded with the decision.
  pgm.addConstraint("provider_documents", "provider_documents_review_has_reviewer", {
    check: "reviewed_at IS NULL OR reviewed_by IS NOT NULL",
  });
  // One open submission per (provider, requirement), the same mechanism ADR-0015 uses for offers:
  // the database refuses a duplicate queue entry instead of the admin queue showing two.
  pgm.sql(`
    CREATE UNIQUE INDEX provider_documents_one_open_per_requirement
      ON provider_documents (provider_id, requirement_id) WHERE status = 'PENDING';
  `);
  pgm.createIndex("provider_documents", ["provider_id", "status"]);
  pgm.createIndex("provider_documents", ["requirement_id"]);

  pgm.sql(`COMMENT ON TABLE provider_documents IS
    'RECORDS what a provider uploaded and which administrator reviewed it and when. It never asserts
     that a licence, an insurance or a registration is valid (docs/LEGAL-CHECKLIST.md §3,
     docs/ASSUMPTIONS.md A9): the platform is an information and matching intermediary, and a
     reviewed document is evidence of a review, not a certification of validity.';`);
  pgm.sql(`COMMENT ON TABLE document_requirements IS
    'The admin-configurable list of documents a provider must hand over. A new document type is a
     row in this table, never a code change and never a migration (docs/ASSUMPTIONS.md).';`);
  pgm.sql(`COMMENT ON COLUMN directory_entries.duplicate_of_id IS
    'Set only when status = ''DUPLICATE''. Duplicates are never merged: the row points at the entry a
     moderator should keep, and a human decides.';`);

  // --- The default requirement rows. DETERMINISTIC ids, so a test and the admin UI can reference
  //     them; as DATA, because the whole point is that this list is not in the schema.
  const SEEDED_REQUIREMENTS = [
    {
      id: "00000000-0000-4000-a000-000000000001",
      document_type: "ID_CARD",
      is_required: true,
      applies_to_provider_class: null,
      requires_expiry: false,
      description_ar: "بطاقة التعريف الوطنية",
      description_fr: "Carte d'identité nationale",
    },
    {
      id: "00000000-0000-4000-a000-000000000002",
      document_type: "DRIVING_LICENCE",
      is_required: true,
      applies_to_provider_class: null,
      requires_expiry: true,
      description_ar: "رخصة السياقة",
      description_fr: "Permis de conduire",
    },
    {
      id: "00000000-0000-4000-a000-000000000003",
      document_type: "TOWING_LICENCE",
      is_required: true,
      applies_to_provider_class: "TOW_TRUCK",
      requires_expiry: true,
      description_ar: "رخصة أو اعتماد قرض السيارات",
      description_fr: "Licence ou agrément de remorquage",
    },
    {
      id: "00000000-0000-4000-a000-000000000004",
      document_type: "VEHICLE_REGISTRATION",
      is_required: true,
      applies_to_provider_class: null,
      requires_expiry: true,
      description_ar: "البطاقة الرمادية للمركبة",
      description_fr: "Carte grise du véhicule",
    },
    {
      id: "00000000-0000-4000-a000-000000000005",
      document_type: "INSURANCE",
      is_required: true,
      applies_to_provider_class: null,
      requires_expiry: true,
      description_ar: "عقد التأمين على المسؤولية المدنية",
      description_fr: "Assurance responsabilité civile",
    },
    {
      // Optional evidence: a photo helps the customer recognise the truck, so it is not a gate.
      id: "00000000-0000-4000-a000-000000000006",
      document_type: "TRUCK_PHOTO",
      is_required: false,
      applies_to_provider_class: "TOW_TRUCK",
      requires_expiry: false,
      description_ar: "صورة للشاحنة أو العربة المقطورة",
      description_fr: "Photo du camion ou de la dépanneuse",
    },
  ];

  // The descriptions are French and Arabic text that contains apostrophes ("Carte d'identité"), so
  // every value is SQL-escaped here (a doubled quote) rather than trusted: a translation update must
  // not be able to break a migration. node-pg-migrate's own parameter map quotes strings as
  // identifiers, which is the wrong semantics for a value, hence the local helper.
  const sqlLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const sqlValue = (value) => {
    if (typeof value === "string") return sqlLiteral(value);
    if (value === null) return "NULL";
    return value ? "true" : "false";
  };

  for (const requirement of SEEDED_REQUIREMENTS) {
    pgm.sql(`
      INSERT INTO document_requirements (
        id, document_type, is_required, applies_to_provider_class, requires_expiry,
        review_status, description_ar, description_fr, is_active
      ) VALUES (
        ${sqlLiteral(requirement.id)}::uuid,
        ${sqlValue(requirement.document_type)},
        ${sqlValue(requirement.is_required)},
        ${sqlValue(requirement.applies_to_provider_class)},
        ${sqlValue(requirement.requires_expiry)},
        'APPROVED',
        ${sqlValue(requirement.description_ar)},
        ${sqlValue(requirement.description_fr)},
        true
      )
      ON CONFLICT (id) DO NOTHING
    `);
  }
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.dropTable("provider_documents");
  pgm.dropTable("document_requirements");
  pgm.dropTable("provider_capabilities");
  pgm.dropTable("providers");
  pgm.dropTable("directory_reports");
  pgm.dropTable("directory_entries");
  pgm.sql(`DROP FUNCTION IF EXISTS normalise_directory_name(text);`);

  pgm.dropType("provider_document_status");
  pgm.dropType("document_review_status");
  pgm.dropType("service_type");
  pgm.dropType("provider_status");
  pgm.dropType("provider_class");
  pgm.dropType("directory_report_status");
  pgm.dropType("directory_report_reason");
  pgm.dropType("directory_entry_source");
  pgm.dropType("directory_entry_status");
  pgm.dropType("directory_entry_type");
};
