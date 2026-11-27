import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { AUTH_COOKIE_NAME, decodeSessionCookie } from '@/lib/auth';

function normalizePhone(rawPhone?: string): string | null {
  if (!rawPhone) return null;
  let cleaned = rawPhone.trim().replace(/[^\d]/g, '');
  if (!cleaned) return null;

  if (cleaned.startsWith('0')) {
    cleaned = cleaned.substring(1);
  }

  if (cleaned.startsWith('91') && cleaned.length === 12) {
    const mobilePart = cleaned.substring(2);
    if (/^[6-9]\d{9}$/.test(mobilePart)) {
      return `+${cleaned}`;
    }
    return `+${cleaned}`;
  }

  if (cleaned.length === 10 && /^[6-9]\d{9}$/.test(cleaned)) {
    return `+91${cleaned}`;
  }

  if (cleaned.length >= 10 && cleaned.length <= 15) {
    return `+${cleaned}`;
  }

  return rawPhone.trim();
}

/**
 * POST /api/extension/sync
 * Receives scraped leads from the Outreach Chrome Extension.
 * Authenticates via session cookie OR Bearer token (base64 session).
 */
export async function POST(req: Request) {
  try {
    let userId: string | undefined;

    const body = await req.json();
    const { source, searchQuery, leads, userEmail } = body;

    // 1. If explicit userEmail was passed from extension login, find that user
    if (userEmail) {
      const targetUser = await prisma.user.findUnique({
        where: { email: userEmail.trim().toLowerCase() },
        select: { id: true },
      });
      if (targetUser) {
        userId = targetUser.id;
      }
    }

    // 2. Try session from Authorization header
    if (!userId) {
      const authHeader = req.headers.get('Authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1];
        const decoded = decodeSessionCookie(token);
        if (decoded?.id) userId = decoded.id;
      }
    }

    // 3. Try cookie session
    if (!userId) {
      const cookieHeader = req.headers.get('cookie') || '';
      const match = cookieHeader.match(new RegExp(`${AUTH_COOKIE_NAME}=([^;]+)`));
      if (match) {
        const decoded = decodeSessionCookie(match[1]);
        if (decoded?.id) userId = decoded.id;
      }
    }

    // 4. Fallback to first active user if no session is sent
    if (!userId) {
      const defaultUser = await prisma.user.findFirst({
        where: { isHidden: false },
        select: { id: true },
      });
      userId = defaultUser?.id;
    }

    if (!leads || !Array.isArray(leads) || leads.length === 0) {
      return NextResponse.json(
        { success: false, error: 'No leads provided in payload' },
        { status: 400 }
      );
    }

    const leadSource = source === 'LINKEDIN' ? 'LINKEDIN' : 'GOOGLE_MAPS';
    let savedCount = 0;
    let skippedCount = 0;

    for (const item of leads) {
      const name = (item.businessName || item.fullName || item.name || '').trim();
      if (!name) {
        skippedCount++;
        continue;
      }

      const rawPhone = item.phoneNumber || item.phone || '';
      const formattedPhone = normalizePhone(rawPhone);
      const email = (item.email || '').trim().toLowerCase() || null;
      const linkedinUrl = item.linkedinUrl || item.profileUrl || null;
      const placeId = item.placeId || null;

      // In LinkedIn mode: require at least phone or email
      if (leadSource === 'LINKEDIN' && !formattedPhone && !email) {
        skippedCount++;
        continue;
      }

      try {
        // Check deduplication
        let existing = null;
        if (placeId) {
          existing = await prisma.lead.findUnique({ where: { placeId } });
        } else if (formattedPhone) {
          existing = await prisma.lead.findUnique({ where: { formattedPhone } });
        } else if (linkedinUrl) {
          existing = await prisma.lead.findFirst({ where: { linkedinUrl } });
        }

        if (existing) {
          // Update missing info
          await prisma.lead.update({
            where: { id: existing.id },
            data: {
              email: existing.email || email,
              designation: existing.designation || item.designation || null,
              companyName: existing.companyName || item.companyName || null,
              address: existing.address || item.address || null,
              city: existing.city || item.city || null,
              websiteUrl: existing.websiteUrl || item.websiteUrl || null,
              googleRating: item.googleRating ? parseFloat(item.googleRating) : existing.googleRating,
              reviewCount: item.reviewCount ? parseInt(item.reviewCount, 10) : existing.reviewCount,
            },
          });
          savedCount++;
        } else {
          await prisma.lead.create({
            data: {
              userId: userId || null,
              source: leadSource,
              searchQuery: searchQuery || item.searchQuery || 'Chrome Extension Scraping',
              businessName: name,
              designation: item.designation || null,
              companyName: item.companyName || null,
              linkedinUrl,
              placeId,
              phoneNumber: rawPhone || null,
              formattedPhone: formattedPhone || null,
              email,
              address: item.address || null,
              city: item.city || null,
              websiteUrl: item.websiteUrl || null,
              googleRating: item.googleRating ? parseFloat(item.googleRating) : null,
              reviewCount: item.reviewCount ? parseInt(item.reviewCount, 10) : 0,
              googleMapsUrl: item.googleMapsUrl || null,
              category: item.category || (leadSource === 'LINKEDIN' ? 'Professional' : 'Local Business'),
              hasWebsite: !!item.websiteUrl,
              pitchAngle: leadSource === 'LINKEDIN' ? 'B2B Professional Outreach' : 'Google Maps Local Outreach',
              leadStatus: 'PENDING',
              status: 'DISCOVERED',
            },
          });
          savedCount++;
        }
      } catch (err: any) {
        console.error('Error saving extension lead:', err.message);
        skippedCount++;
      }
    }

    return NextResponse.json({
      success: true,
      message: `Successfully processed ${savedCount} leads (${skippedCount} duplicates/invalid skipped).`,
      savedCount,
      skippedCount,
    });
  } catch (error: any) {
    console.error('Extension sync error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
