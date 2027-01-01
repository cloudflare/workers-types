import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    // Only the declarations are formatted.
    ignorePatterns: ["/*", "!/definitions", "/definitions/*", "!/definitions/*.d.ts"],
  },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: cloudflare.ignorePatterns,
    // `check:type` checks the declarations together with the runtime types they depend on.
    options: {
      typeCheck: false,
      // Two `eslint-disable-line` comments in `aig.d.ts` are unused.
      reportUnusedDisableDirectives: "off",
    },
    overrides: [
      {
        files: ["definitions/**"],
        rules: {
          // Style only. Fixing these would rewrite most declarations.
          "typescript/array-type": "off",
          "unicorn/numeric-separators-style": "off",

          // Fixing these would change the public types.
          "quality/no-unknown-returns": "off",
          "quality/no-unsafe-dictionary-type": "off",
          "typescript/no-empty-object-type": "off",
          "typescript/no-explicit-any": "off",

          // `aig.d.ts` has two bare `eslint-disable-line` comments.
          "unicorn/no-abusive-eslint-disable": "off",
        },
      },
    ],
  },
});
