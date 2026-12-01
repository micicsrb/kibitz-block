/**
 * Centralized external links (single source of truth).
 * Copyright (C) 2026 micicsrb and KibitzBlock contributors
 */

export interface ExternalLinks {
  readonly githubRepo: string;
  readonly issues: string;
  readonly privacyPolicy: string;
  readonly kofi: string | null;
  readonly githubSponsors: string | null;
}

export const EXTERNAL_LINKS: ExternalLinks = {
  githubRepo: "https://github.com/micicsrb/kibitz-block",
  issues: "https://github.com/micicsrb/kibitz-block/issues",
  privacyPolicy: "https://github.com/micicsrb/kibitz-block/blob/main/PRIVACY.md",
  kofi: "https://ko-fi.com/micicsrb",
  githubSponsors: null,
};
