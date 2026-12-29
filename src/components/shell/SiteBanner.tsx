import { siteBanner, useSiteData } from "@/lib/siteContent";

/**
 * The site-wide announcement the owner sets on the Website screen (`banner`).
 * Renders nothing when the key is unset — the site carries no banner by default.
 */
export function SiteBanner() {
  const { content } = useSiteData();
  const banner = siteBanner(content);
  if (!banner) return null;

  return (
    <div className={`site-banner site-banner--${banner.tone}`} role="status">
      <p>
        {banner.href ? <a href={banner.href}>{banner.text}</a> : banner.text}
      </p>
    </div>
  );
}
