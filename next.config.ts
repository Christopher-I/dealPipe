import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Mastra and the Postgres driver use Node APIs directly; let Node require
  // them rather than bundling them into the server build. (`pg` is already on
  // Next's default external list.)
  serverExternalPackages: ["@mastra/core", "@mastra/memory", "@mastra/pg"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
    ],
  },
};

export default nextConfig;
