import type { APIRoute } from "astro";
import { preview } from "../lib/benefits";

export const GET: APIRoute = ({ site }) => {
  const body = site && !preview
    ? "User-agent: *\nAllow: /\nSitemap: " + new URL("/sitemap.xml", site).href + "\n"
    : "User-agent: *\nDisallow: /\n";
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
