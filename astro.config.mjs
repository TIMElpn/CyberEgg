import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

const configuredUrl = process.env.CYBEREGG_SITE_URL?.trim();
const site = configuredUrl ? new URL(configuredUrl) : undefined;
if (site && (!["https:", "http:"].includes(site.protocol) || site.pathname !== "/" ||
  site.username || site.password || site.search || site.hash)) {
  throw new Error("CYBEREGG_SITE_URL 必须为网站根地址，如 https://example.com");
}
const email = process.env.CYBEREGG_CONTACT_EMAIL?.trim();
if (email && !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
  throw new Error("CYBEREGG_CONTACT_EMAIL 必须为可公开使用的邮箱地址");
}

export default defineConfig({
  site: site?.origin,
  devToolbar: { enabled: false },
  vite: { plugins: [tailwindcss()] },
});
