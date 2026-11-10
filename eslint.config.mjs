// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettierConfig from "eslint-config-prettier";
import importX from "eslint-plugin-import-x";
// eslint-plugin-import-x exposes its rule set as the default CJS-interop export.
const importRules = importX.default ?? importX;

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/.expo/**",
      "apps/mobile-provider/**",
      "openapi.yaml",
      "pnpm-lock.yaml",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  prettierConfig,
  {
    name: "roadhelp/import-x",
    plugins: { "import-x": importRules },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // The constitution: no `any` in application code without a written justification.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": "error",
      // A deliberately unused parameter is named `_name`; the underscore is the signal, and it is
      // honoured here so a Phase 2 contract parameter never needs a per-file disable.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
      "@typescript-eslint/no-unnecessary-condition": "error",
      eqeqeq: ["error", "always"],
      "no-console": ["error", { allow: ["warn", "error"] }],
      "object-shorthand": ["error", "always"],
      "prefer-const": "error",
      "import-x/no-cycle": ["error", { maxDepth: Infinity }],
      "import-x/no-default-export": "off",
    },
  },
  {
    // Vitest config files sit beside each package's sources but are not part of the compiled program
    // (they are outside tsconfig rootDir), so they get a default project instead of failing to be
    // found by the project service.
    name: "roadhelp/tooling-configs",
    // Each app has a tsconfig.tools.json that covers its config files; it is resolved relative to the
    // nearest package.json, which is where `pnpm --filter … run lint` runs from.
    files: ["**/vitest.config.ts", "**/vitest.*.config.ts", "**/vite.config.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        project: ["./tsconfig.json", "./tsconfig.tools.json"],
      },
    },
  },
  {
    // The node-pg-migrate migrations are CommonJS `.cjs` run directly by the tool (ADR-0003), so they
    // are outside every tsconfig. They still get the repo's syntax and style rules — a schema change
    // that nobody lints is a schema change nobody reads — but NOT the type-aware rules, which need a
    // program these files are not part of. `disableTypeChecked` is typescript-eslint's own preset for
    // exactly this case; without it, every type-aware rule throws instead of no-op'ing.
    // The preset is spread FIRST so this block's own `languageOptions` (the CommonJS globals) survive.
    ...tseslint.configs.disableTypeChecked,
    name: "roadhelp/migration-files",
    files: ["**/src/db/migrations/*.cjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      // The migration DSL is `exports.up = (pgm) => …`; without these, `exports` and `require` are
      // flagged as undefined globals in every single file.
      globals: {
        module: "writable",
        exports: "writable",
        require: "readonly",
        process: "readonly",
      },
      parserOptions: { projectService: false },
    },
  },
  {
    // node-pg-migrate runs .cjs files directly, so they are CommonJS and sit outside the package's ESM
    // program and outside rootDir: src. Their own tsconfig.migrations.json is what lets the
    // type-aware rules resolve them; without it every migration file is a lint parsing error.
    name: "roadhelp/migration-files",
    files: ["**/src/db/migrations/**/*.cjs"],
    languageOptions: {
      parserOptions: {
        // projectService OFF here, so the explicit `project` array is what governs: projectService
        // resolves a file against the nearest tsconfig, which for these is none.
        projectService: false,
        // Relative to this file (the repo root), because the repo has no root tsconfig.json: its
        // presets live in tsconfig.base.json and each package has its own config.
        project: ["apps/api/tsconfig.json", "apps/api/tsconfig.migrations.json"],
        tsconfigRootDir: import.meta.dirname,
        ecmaVersion: 2022,
        sourceType: "commonjs",
      },
      globals: { module: "writable", exports: "writable", require: "readonly" },
    },
    rules: {
      // `module.exports` is the API node-pg-migrate calls, not a CommonJS accident.
      "@typescript-eslint/no-var-requires": "off",
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    // Test files may use console and relaxed typing for fixtures.
    files: ["**/*.spec.ts", "**/*.test.ts", "**/test-helpers/**"],
    rules: {
      "no-console": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
    },
  },
  {
    // Domain invariants: never allow a silent fallback that hides a state-machine violation.
    files: ["packages/shared/src/**"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/strict-boolean-expressions": ["error", { allowNullableBoolean: true }],
    },
  },
);
