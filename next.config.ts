import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // The dev badge sits on top of the chat input.
  devIndicators: false,
  partialPrefetching: true,
  // Loads its .wasm file from disk next to its JS; bundling loses the file.
  serverExternalPackages: ["libpg-query"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
