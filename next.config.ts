import type { NextConfig } from "next";
import path from "path";

import { brebActivo, rutaRecarga } from "./lib/recargas";

const nextConfig: NextConfig = {
  async redirects() {
    return brebActivo ? [] : [
      { source: "/recargas-automaticas", destination: rutaRecarga, permanent: false },
      { source: "/admin/promociones-recargas", destination: "/admin/nequi", permanent: false },
    ];
  },
  turbopack: {
    root: path.resolve(__dirname),
  },

  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
    ],
    formats: ["image/webp"],
  },
};

export default nextConfig;