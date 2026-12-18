import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["node_modules/", "data/"] },
  js.configs.recommended,
  { files: ["app/static/js/**/*.js"], languageOptions: { globals: globals.browser } },
  { files: ["app/static/sw.js"], languageOptions: { sourceType: "script", globals: globals.serviceworker } },
  { files: ["eslint.config.js"], languageOptions: { globals: globals.node } },
];
