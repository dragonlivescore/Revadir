export default [
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "node_modules/**",
      "playwright-report/**",
      "test-results/**",
      "pocketbase/pb_hooks/**",
      "pocketbase/pb_migrations/**"
    ]
  },
  {
    files: [
      "js/**/*.js",
      "public/**/*.js",
      "scripts/**/*.mjs",
      "tests/**/*.js",
      "vite.config.js",
      "vitest.config.js",
      "playwright.config.js"
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        window: "readonly",
        document: "readonly",
        navigator: "readonly",
        localStorage: "readonly",
        sessionStorage: "readonly",
        location: "readonly",
        history: "readonly",
        fetch: "readonly",
        Request: "readonly",
        Response: "readonly",
        Headers: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        AbortController: "readonly",
        EventSource: "readonly",
        CustomEvent: "readonly",
        Event: "readonly",
        Blob: "readonly",
        FileReader: "readonly",
        FormData: "readonly",
        Image: "readonly",
        HTMLElement: "readonly",
        caches: "readonly",
        self: "readonly",
        clients: "readonly",
        console: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        queueMicrotask: "readonly",
        performance: "readonly",
        crypto: "readonly",
        process: "readonly",
        globalThis: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
        btoa: "readonly",
        atob: "readonly"
      }
    },
    rules: {
      "no-dupe-keys": "error",
      "no-duplicate-case": "error",
      "no-unreachable": "error",
      "no-func-assign": "error",
      "no-import-assign": "error",
      "no-const-assign": "error",
      "no-redeclare": "error",
      "use-isnan": "error",
      "valid-typeof": "error",
      "no-unsafe-finally": "error",
      "no-debugger": "error",
      "no-self-assign": "error",
      "no-compare-neg-zero": "error",
      "no-dupe-args": "error",
      "no-loss-of-precision": "error"
    }
  },
  {
    files: ["pocketbase/scripts/k6-load-test.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        __ENV: "readonly",
        __VU: "readonly",
        __ITER: "readonly"
      }
    },
    rules: {
      "no-dupe-keys": "error",
      "no-duplicate-case": "error",
      "no-unreachable": "error",
      "no-const-assign": "error",
      "no-redeclare": "error",
      "use-isnan": "error",
      "valid-typeof": "error",
      "no-undef": "error",
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }]
    }
  },
  {
    files: [
      "scripts/**/*.mjs",
      "tests/e2e/**/*.js",
      "tests/ci-and-load-config.test.js",
      "vite.config.js",
      "vitest.config.js",
      "playwright.config.js"
    ],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        Event: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        localStorage: "readonly",
        navigator: "readonly",
        window: "readonly",
        document: "readonly",
        process: "readonly",
        structuredClone: "readonly"
      }
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }]
    }
  }
];
