/** Opportunity Radar defaults. Kept apart from the handler so agent-metadata (client-side) can import them. */

export const DEFAULT_QUERIES = [
  `site:linkedin.com/posts "looking for someone to build" (CRM OR ERP OR app OR software OR portal OR platform)`,
  `site:linkedin.com/posts "custom CRM" ("looking for" OR "need someone" OR "recommend" OR "DM me")`,
  `site:linkedin.com/posts ("looking for a developer" OR "looking for developers" OR "need a developer") build -hiring -"we are hiring"`,
  `site:linkedin.com/posts ("recommendations for" OR "anyone recommend" OR "anyone know") ("software development" OR "dev shop" OR "development agency" OR "app developer")`,
  `site:linkedin.com/posts ("need an app built" OR "build an app" OR "build a platform" OR "build software") ("DM me" OR "comment below" OR "recommend")`,
  `site:linkedin.com/posts "looking for" (ERP OR "inventory software" OR "invoicing software" OR "field service software") recommend`,
  `site:linkedin.com/posts ("looking for an SEO" OR "recommend an SEO" OR "need an SEO" OR "SEO agency recommendations")`,
  `site:linkedin.com/posts ("looking for an agency" OR "agency recommendations") (SEO OR "link building" OR "organic traffic")`,
  `site:reddit.com ("looking for a developer to build" OR "looking for someone to build") (CRM OR app OR SaaS OR software)`,
  `site:reddit.com ("looking for" OR "recommend") ("SEO agency" OR "SEO company") -"for hire"`,
].join("\n");

export const DEFAULT_BRANDS = [
  "DEV.co (https://dev.co) — custom software development: custom CRMs, ERPs, portals, internal tools, web and mobile apps, AI agents, integrations. Best fit when someone wants something built for them.",
  "ERP.io (https://erp.io) — an AI-first business OS that is ready now: CRM, quotes, invoicing, inventory, projects, e-sign and marketing modules, configurable per business. Best fit for a small or mid-size business that wants CRM/ERP/quoting/inventory software without a months-long custom build.",
  "SEO.co (https://seo.co) — SEO, link building, content marketing and AI-search visibility. Best fit when someone is looking for an SEO agency, consultant or more organic traffic.",
].join("\n");

export const DEFAULT_RECIPIENTS = "nate@dev.co, eric@dev.co, tim@seo.co, sam@seo.co";
