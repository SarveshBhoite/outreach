import axios from 'axios';

export interface LinkedInLead {
  fullName: string;
  designation?: string;
  companyName?: string;
  city?: string;
  linkedinUrl?: string;
  phoneNumber?: string;
  formattedPhone?: string;
  email?: string;
  searchQuery: string;
}

/**
 * Normalizes Indian and international phone numbers
 */
export function normalizePhoneNumber(rawPhone?: string, defaultCountry = '91'): string | null {
  if (!rawPhone) return null;
  let cleaned = rawPhone.trim().replace(/[^\d]/g, '');
  if (!cleaned) return null;

  // Remove leading 0
  if (cleaned.startsWith('0')) {
    cleaned = cleaned.substring(1);
  }

  // If already prefixed with 91 (e.g. 919876543210)
  if (cleaned.startsWith('91') && cleaned.length === 12) {
    const mobilePart = cleaned.substring(2);
    if (/^[6-9]\d{9}$/.test(mobilePart)) {
      return `+${cleaned}`;
    }
    return null;
  }

  // Standard 10-digit Indian mobile
  if (cleaned.length === 10 && /^[6-9]\d{9}$/.test(cleaned)) {
    return `+${defaultCountry}${cleaned}`;
  }

  // Generic international mobile (10 to 15 digits)
  if (cleaned.length >= 10 && cleaned.length <= 15) {
    if (cleaned.startsWith('91') && !/^[6-9]/.test(cleaned.substring(2))) {
      return null;
    }
    return `+${cleaned}`;
  }

  return null;
}

/**
 * Searches LinkedIn profiles via Google X-Ray index.
 * Only returns candidates that have a verified Phone Number or Email address.
 */
export async function searchLinkedInLeads(
  roleTitle: string,
  location: string,
  maxResults: number = 50
): Promise<LinkedInLead[]> {
  const searchQuery = `${roleTitle} in ${location}`;
  const leads: LinkedInLead[] = [];
  const seenUrls = new Set<string>();

  // Phone prefixes to detect in snippets: +91, 091, 91, Indian 10-digit starting with 6-9
  const phoneRegex = /(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}/g;
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  // We query Google X-Ray for LinkedIn profiles:
  // e.g. site:linkedin.com/in/ "Director" "Real Estate" "Pune"
  const queries = [
    `site:linkedin.com/in/ "${roleTitle}" "${location}"`,
    `site:linkedin.com/in/ "${roleTitle}" ${location} phone OR mobile OR call OR whatsapp`,
    `site:linkedin.com/in/ "${roleTitle}" ${location} contact OR email OR gmail`,
  ];

  for (const q of queries) {
    if (leads.length >= maxResults) break;

    try {
      // Use DuckDuckGo HTML / Google SERP endpoints for scraping public LinkedIn snippets
      const encodedQuery = encodeURIComponent(q);
      const searchUrl = `https://html.duckduckgo.com/html/?q=${encodedQuery}`;

      const res = await axios.get(searchUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        timeout: 10000,
      });

      const html = res.data as string;

      // Extract results from DuckDuckGo HTML
      // Links have class "result__url" or href="/l/?kh=-1&uddg=https%3A%2F%2Fwww.linkedin.com%2Fin%2F..."
      const linkRegex = /uddg=(https%3A%2F%2F[a-z]{2,3}\.linkedin\.com%2Fin%2F[^&"]+)/gi;
      const snippetBlockRegex = /<div class="result__snippet[^>]*>([\s\S]*?)<\/div>/gi;
      const titleBlockRegex = /<a class="result__url"[^>]*>([\s\S]*?)<\/a>/gi;

      // Match all LinkedIn URLs
      const matches = [...html.matchAll(/href="[^"]*uddg=(https%3A%2F%2F[^"&]+)"/gi)];

      for (const m of matches) {
        if (leads.length >= maxResults) break;

        const rawUrl = decodeURIComponent(m[1]);
        if (!rawUrl.includes('linkedin.com/in/')) continue;

        // Clean LinkedIn URL
        const cleanUrl = rawUrl.split('?')[0].replace(/\/$/, '');
        if (seenUrls.has(cleanUrl)) continue;
        seenUrls.add(cleanUrl);

        // Find associated text around this match to extract Name, Phone, Email
        const urlIndex = html.indexOf(m[1]);
        const snippetWindow = html.substring(
          Math.max(0, urlIndex - 400),
          Math.min(html.length, urlIndex + 800)
        );
        const cleanSnippet = snippetWindow.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

        // Check for phone number
        const phoneMatches = cleanSnippet.match(phoneRegex);
        let validPhone: string | null = null;
        if (phoneMatches) {
          for (const rawP of phoneMatches) {
            const normalized = normalizePhoneNumber(rawP);
            if (normalized) {
              validPhone = normalized;
              break;
            }
          }
        }

        // Check for email address
        const emailMatches = cleanSnippet.match(emailRegex);
        let validEmail: string | null = null;
        if (emailMatches) {
          for (const e of emailMatches) {
            // Ignore generic asset/site emails
            if (!e.includes('duckduckgo') && !e.includes('example') && !e.includes('w3.org')) {
              validEmail = e.toLowerCase();
              break;
            }
          }
        }

        // STRICT REQUIREMENT: If neither number nor mail is present, skip!
        if (!validPhone && !validEmail) {
          continue;
        }

        // Extract Name from URL path or Title: e.g. /in/rajesh-sharma-1234 -> Rajesh Sharma
        const slug = cleanUrl.split('/in/')[1] || '';
        let extractedName = slug
          .replace(/-[0-9a-fA-F]{5,}/g, '') // remove random alphanumeric hash suffixes
          .replace(/-\d+$/, '')             // remove numerical suffixes
          .split('-')
          .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
          .join(' ');

        // Fallback or refine name if too short or malformed
        if (extractedName.length < 3 || extractedName.includes('/')) {
          extractedName = roleTitle;
        }

        leads.push({
          fullName: extractedName,
          designation: roleTitle,
          companyName: undefined,
          city: location,
          linkedinUrl: cleanUrl,
          phoneNumber: validPhone || undefined,
          formattedPhone: validPhone || undefined,
          email: validEmail || undefined,
          searchQuery: searchQuery,
        });
      }
    } catch (err: any) {
      console.error('[LinkedIn Scraper Error]:', err.message);
    }
  }

  return leads;
}
