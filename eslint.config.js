import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/release/**",
      "src/renderer/**",
      "src/remote-web/**",
      // Plain CommonJS outside every tsconfig, so the typed rules cannot read it.
      "src/electron/preload.cjs",
    ],
  },
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      // Numbers print as expected, and `() => doIt()` is a common callback.
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/no-confusing-void-expression": ["error", { ignoreArrowShorthand: true }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
  {
    // tsconfig.json leaves the root tests out of the build; they have their own project.
    files: ["src/**/*.test.ts"],
    languageOptions: {
      parserOptions: { projectService: false, project: "./tsconfig.test.json" },
    },
  },
  {
    // node:test's describe()/it() return promises the runner tracks itself.
    files: ["**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      // A wrong assumption in a test fails that test, and fakes are often async without awaiting.
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unnecessary-condition": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
);
