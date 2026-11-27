import axios from 'axios';

export interface PlaceLead {
  placeId: string;
  businessName: string;
  category?: string;
  address?: string;
  city?: string;
  phoneNumber?: string;
  formattedPhone?: string;
  websiteUrl?: string;
  email?: string;
  googleRating?: number;
  reviewCount?: number;
  googleMapsUrl?: string;
  searchQuery?: string;
}

export function normalizePhoneNumber(rawPhone?: string, defaultCountry = '91'): string | null {
  if (!rawPhone) return null;
  let cleaned = rawPhone.trim().replace(/[^\d]/g, '');
  if (!cleaned) return null;

  // If starts with 0 (e.g. 09876543210 or landline 01140581389)
  if (cleaned.startsWith('0')) {
    cleaned = cleaned.substring(1);
  }

  // If already prefixed with 91 (e.g. 919876543210)
  if (cleaned.startsWith('91') && cleaned.length === 12) {
    const mobilePart = cleaned.substring(2);
    // WhatsApp requires a valid mobile number starting with 6, 7, 8, or 9
    if (/^[6-9]\d{9}$/.test(mobilePart)) {
      return `+${cleaned}`;
    }
    return null; // Exclude landlines like 911140581389 (Delhi landline)
  }

  // If 10-digit standard Indian mobile number
  if (cleaned.length === 10 && /^[6-9]\d{9}$/.test(cleaned)) {
    return `+${defaultCountry}${cleaned}`;
  }

  // Generic international mobile validation (10 to 15 digits)
  if (cleaned.length >= 10 && cleaned.length <= 15) {
    // If it's an Indian length (12 digits) but failed mobile prefix check, reject landline
    if (cleaned.startsWith('91') && !/^[6-9]/.test(cleaned.substring(2))) {
      return null;
    }
    return `+${cleaned}`;
  }

  return null;
}

/**
 * High-capacity Google Places search:
 * If requested count > 60, automatically breaks down city queries into sub-localities
 * to overcome the 60-result barrier and deliver 100, 250, 500+ leads.
 */
export async function searchGooglePlaces(
  query: string,
  maxResults: number = 20,
  apiKey: string = process.env.GOOGLE_PLACES_API_KEY || ''
): Promise<PlaceLead[]> {
  if (!apiKey) {
    throw new Error('GOOGLE_PLACES_API_KEY is not configured.');
  }

  // Major locality suffixes for Indian cities to expand search automatically if > 60
  const subLocalities = [
    '', // original query first
    'East',
    'West',
    'North',
    'South',
    'Central',
    'Main Road',
    'Market',
    'Industrial Area',
    'MIDC',
    'City Center',
  ];

  const leads: PlaceLead[] = [];
  const seenPlaceIds = new Set<string>();

  for (const suffix of subLocalities) {
    if (leads.length >= maxResults) break;

    const subQuery = suffix ? `${query} ${suffix}` : query;

    try {
      let nextPageToken: string | undefined = undefined;
      let queryCandidatesCount = 0;

      do {
        let searchUrl = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(
          subQuery
        )}&key=${apiKey}`;

        if (nextPageToken) {
          searchUrl += `&pagetoken=${nextPageToken}`;
          await new Promise((r) => setTimeout(r, 2000));
        }

        const searchRes = await axios.get(searchUrl);

        if (
          searchRes.data.status &&
          searchRes.data.status !== 'OK' &&
          searchRes.data.status !== 'ZERO_RESULTS'
        ) {
          break;
        }

        const results = searchRes.data.results || [];
        for (const item of results) {
          if (seenPlaceIds.has(item.place_id)) continue;
          seenPlaceIds.add(item.place_id);

          try {
            const placeId = item.place_id;
            const detailsUrl = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${placeId}&fields=name,formatted_address,formatted_phone_number,international_phone_number,website,rating,user_ratings_total,url,types&key=${apiKey}`;

            const detailRes = await axios.get(detailsUrl);
            const detail = detailRes.data.result || {};

            const rawPhone = detail.international_phone_number || detail.formatted_phone_number;
            const formattedPhone = normalizePhoneNumber(rawPhone);

            const types: string[] = detail.types || item.types || [];
            const cleanCategory =
              types
                .filter((t) => !['point_of_interest', 'establishment'].includes(t))
                .map((t) => t.replace(/_/g, ' '))
                .join(', ') || query;

            let city = '';
            const addressParts = (detail.formatted_address || item.formatted_address || '').split(',');
            if (addressParts.length > 2) {
              city = addressParts[addressParts.length - 2].trim();
            }

            leads.push({
              placeId: placeId,
              businessName: detail.name || item.name,
              category: cleanCategory,
              address: detail.formatted_address || item.formatted_address || '',
              city: city,
              phoneNumber: rawPhone,
              formattedPhone: formattedPhone || undefined,
              websiteUrl: detail.website || undefined,
              email: undefined,
              googleRating: detail.rating || item.rating || 0,
              reviewCount: detail.user_ratings_total || item.user_ratings_total || 0,
              searchQuery: query,
              googleMapsUrl:
                detail.url ||
                `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                  detail.name || item.name
                )}&query_place_id=${placeId}`,
            });

            if (leads.length >= maxResults) break;
          } catch (itemErr) {
            // continue silently
          }
        }

        queryCandidatesCount += results.length;
        nextPageToken = searchRes.data.next_page_token;

        if (leads.length >= maxResults || !nextPageToken || queryCandidatesCount >= 60) {
          break;
        }
      } while (leads.length < maxResults && nextPageToken);
    } catch (subErr) {
      // Move to next sublocality
    }

    // If user only asked for <= 60 leads, 1 round is enough
    if (maxResults <= 60) {
      break;
    }
  }

  return leads;
}
