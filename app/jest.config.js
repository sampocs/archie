process.env.TZ = "America/New_York"; // Snooze tests rely on a fixed zone with a DST change.

// Ships untranspiled source, so it joins the packages the preset lets Babel transform.
const UNTRANSPILED = "@bsky.app/react-native-uitextview";
const presetPatterns = require("jest-expo/jest-preset").transformIgnorePatterns;

module.exports = {
  preset: "jest-expo",
  transformIgnorePatterns: presetPatterns.map((pattern) => pattern.replace("(?!(", `(?!(${UNTRANSPILED}|`)),
  testMatch: ["<rootDir>/src/**/*.test.ts"],
};
