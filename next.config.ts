import type { NextConfig } from "next";

const mediaUrl = process.env.MEDIA_PUBLIC_URL ? new URL(process.env.MEDIA_PUBLIC_URL) : null;

const nextConfig: NextConfig = {
  devIndicators: false,
  turbopack: {
    root: __dirname,
  },
  images: {
    remotePatterns: [
      ...(mediaUrl && ["http:", "https:"].includes(mediaUrl.protocol) ? [{
        protocol: mediaUrl.protocol === "https:" ? "https" as const : "http" as const,
        hostname: mediaUrl.hostname,
        port: mediaUrl.port,
        pathname: "/media/**",
        search: "",
      }] : []),
      {
        protocol: "https",
        hostname: "placehold.co",
      },
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
    ],
  },
};

export default nextConfig;
