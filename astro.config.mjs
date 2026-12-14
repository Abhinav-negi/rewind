import { writeFileSync } from "node:fs";
import { defineConfig } from "astro/config";

// The public address lives only here. Base.astro reads it as Astro.site; robots.txt and sitemap.xml are written from it.
const site = "https://rewind-chess.vercel.app";
const pages = ["/", "/privacy"]; // indexable pages only: not /app or /mock

const seoFiles = {
  name: "seo-files",
  hooks: {
    "astro:config:setup": ({ config, command }) => {
      if (command !== "build") return;
      const url = (p) => new URL(p, site).href;
      writeFileSync(new URL("robots.txt", config.publicDir), `User-agent: *\nAllow: /\n\nSitemap: ${url("/sitemap.xml")}\n`);
      writeFileSync(new URL("sitemap.xml", config.publicDir),
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `  <url><loc>${url(p)}</loc></url>`).join("\n")}\n</urlset>\n`);
    },
  },
};

// "file" format + trailingSlash "never" gives /privacy.html, served as /privacy by vercel.json cleanUrls.
export default defineConfig({
  site,
  trailingSlash: "never",
  build: { format: "file" },
  integrations: [seoFiles],
});
