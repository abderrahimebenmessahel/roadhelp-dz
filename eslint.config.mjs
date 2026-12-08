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
      "openapi.yaml",
      "pnpm-lock.yaml",
      // Third-party build artifacts committed on purpose, with their licence recorded beside them:
      // the ICU WebAssembly RTL text plugin the map loads, and the OFL fonts the glyphs come from.
      // Linting a 207 KB minified bundle produces "was not found by the project service", which is a
      // message about eslint's own config rather than about any defect.
      "apps/web-customer/public/rtl/**",
      "apps/web-admin/public/rtl/**",
      "data/maps/fonts/**",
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
      // `ignoreExternal` keeps the rule from parsing dependencies: react-native publishes Flow-typed
      // source, and a cycle check inside node_modules is neither our cycle nor a file this repo can
      // parse. The error it prints is about the parser, never about our code.
      "import-x/no-cycle": ["error", { maxDepth: Infinity, ignoreExternal: true }],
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
    // node-pg-migrate runs .cjs files directly, so they are CommonJS and sit outside the package's ESM
    // program and outside rootDir: src. Their own tsconfig.migrations.json is what lets the
    // type-aware rules resolve them; without it every migration file is a lint parsing error.
    name: "roadhelp/migration-files",
    files: ["**/src/db/migrations/**/*.cjs", "**/src/db/**/*.d.cts"],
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
    // The customer PWA's e2e suite and its Playwright config sit outside every tsconfig that
    // `projectService` can discover (that service looks for a `tsconfig.json`, and this app has
    // `tsconfig.app.json` and `tsconfig.node.json` instead). Naming the projects here is what makes
    // the type-aware rules work on them; without it every e2e file is a parsing error rather than a
    // lint result, which is how a whole suite escapes the constitution's type checking.
    name: "roadhelp/web-customer-e2e",
    files: ["apps/web-customer/playwright.config.ts", "apps/web-customer/e2e/**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: ["apps/web-customer/tsconfig.app.json", "apps/web-customer/tsconfig.node.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // The admin dashboard's Playwright suite is Node code outside the app program, exactly like the
    // customer suite above: naming its project is what makes the type-aware rules parse it.
    name: "roadhelp/web-admin-e2e",
    files: ["apps/web-admin/playwright.config.ts", "apps/web-admin/e2e/**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: ["apps/web-admin/tsconfig.e2e.json"],
        tsconfigRootDir: import.meta.dirname,
      },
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
