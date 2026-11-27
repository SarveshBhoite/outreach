import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSessionFromCookies } from '@/lib/auth';
import { searchLinkedInLeads } from '@/lib/linkedinScraper';

export async function POST(request: Request) {
  try {
    const session = await getSessionFromCookies();
    if (!session) {
      return NextResponse.json({ success: false, error: 'Unauthorized. Please log in.' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { roleTitle, location, maxResults } = body;

    if (!roleTitle || !location) {
      return NextResponse.json(
        { success: false, error: 'Role/Designation and Location are required.' },
        { status: 400 }
      );
    }

    const limit = Math.min(Math.max(parseInt(maxResults || '50', 10), 10), 500);
    const searchQuery = `${roleTitle} in ${location}`;

    // 1. Create Campaign
    const campaign = await prisma.campaign.create({
      data: {
        userId: session.id,
        name: `LinkedIn: ${roleTitle} - ${location} (${new Date().toLocaleDateString()})`,
        targetNiche: roleTitle,
        targetLocation: location,
        status: 'ACTIVE',
      },
    });

    // 2. Run LinkedIn Decision Makers Extraction
    const rawLeads = await searchLinkedInLeads(roleTitle, location, limit);

    let savedCount = 0;
    const leads = [];

    for (const raw of rawLeads) {
      try {
        // STRICT CHECK: Must have either valid phone or email
        if (!raw.formattedPhone && !raw.email) {
          continue;
        }

        // Deduplicate by LinkedIn URL or Phone
        const existing = await prisma.lead.findFirst({
          where: {
            OR: [
              ...(raw.linkedinUrl ? [{ linkedinUrl: raw.linkedinUrl }] : []),
              ...(raw.formattedPhone ? [{ formattedPhone: raw.formattedPhone }] : []),
            ],
          },
        });

        if (!existing) {
          const lead = await prisma.lead.create({
            data: {
              campaign: { connect: { id: campaign.id } },
              user: { connect: { id: session.id } },
              source: 'LINKEDIN',
              searchQuery: searchQuery,
              businessName: raw.fullName,
              designation: raw.designation || roleTitle,
              companyName: raw.companyName,
              city: raw.city || location,
              linkedinUrl: raw.linkedinUrl,
              phoneNumber: raw.phoneNumber,
              formattedPhone: raw.formattedPhone,
              email: raw.email,
              leadStatus: 'PENDING',
              status: 'DISCOVERED',
            },
          });
          savedCount++;
          leads.push(lead);
        }
      } catch (saveErr) {
        // Ignore single lead save errors
      }
    }

    // 3. Update campaign counts
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        totalLeadsFound: rawLeads.length,
        totalAudited: savedCount,
      },
    });

    return NextResponse.json({
      success: true,
      message: `Extracted ${savedCount} high-quality LinkedIn decision maker leads with verified contact details.`,
      data: {
        totalFound: rawLeads.length,
        totalSaved: savedCount,
        campaignId: campaign.id,
        leads,
      },
    });
  } catch (error: any) {
    console.error('LinkedIn Scraper Endpoint Error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'LinkedIn extraction failed.' },
      { status: 500 }
    );
  }
}
