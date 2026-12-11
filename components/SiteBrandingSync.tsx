"use client";

import { useCallback, useEffect } from "react";
import { getDisplaySettings } from "../lib/displaySettings";

// Componente silencioso que sincroniza branding o configuración visual del sitio al cargar la app.
export default function SiteBrandingSync() {
  const loadFavicon = useCallback(async () => {
    const faviconUrl = (await getDisplaySettings().catch(() => null))?.faviconUrl;
    if (!faviconUrl) return;

    let link = document.querySelector(
      "link[rel='icon']"
    ) as HTMLLinkElement | null;

    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }

    link.href = faviconUrl;
  }, []);

  useEffect(() => {
    void loadFavicon();
  }, [loadFavicon]);

  return null;
}
