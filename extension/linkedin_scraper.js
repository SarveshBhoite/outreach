// linkedin_scraper.js - Injected into LinkedIn search tabs
(function () {
  console.log('[Outreach Extractor] LinkedIn scraper ready.');

  let isScraping = false;
  let shouldStop = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Helper function: Fetch contact-info modal page directly from profile
  async function fetchProfileContactInfo(profileUrl) {
    let phone = '';
    let email = '';
    let address = '';
    try {
      const cleanUrl = profileUrl.split('?')[0].replace(/\/+$/, '');
      const contactUrl = `${cleanUrl}/overlay/contact-info/`;

      const response = await fetch(contactUrl, {
        method: 'GET',
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9',
          'X-Requested-With': 'XMLHttpRequest'
        },
        credentials: 'include' // uses user's active LinkedIn session
      });

      if (response.ok) {
        const htmlText = await response.text();

        // 1. Phone matching:
        // Handles: 9420467377, +91 94204 67377, 09420467377, or any 10-13 digit mobile
        const phoneSectionMatch = htmlText.match(/section class="ci-phone"[\s\S]*?<\/section>/i) ||
                                  htmlText.match(/class="[^"]*phone[^"]*"[\s\S]*?<\/li>/i) ||
                                  htmlText.match(/(?:Phone|Mobile)[\s\S]{1,150}?<\/section>/i);
        const searchScope = phoneSectionMatch ? phoneSectionMatch[0] : htmlText;

        const phoneMatch = searchScope.match(/(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}/) ||
                           searchScope.match(/(?:Phone|Mobile|tel:)[\s\S]{1,100}?([6-9]\d{9}|\+?\d{10,13})/i) ||
                           htmlText.match(/(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{9}/);
        if (phoneMatch) {
          const raw = phoneMatch[1] || phoneMatch[0];
          phone = raw.replace(/[^\d+]/g, '').trim();
        }

        // 2. Email matching:
        const emailMatch = htmlText.match(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
                           htmlText.match(/class="ci-email"[\s\S]*?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
                           htmlText.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (emailMatch) {
          email = emailMatch[1] || emailMatch[0];
        }

        // 3. Address matching:
        const addressMatch = htmlText.match(/section class="ci-address"[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i) ||
                             htmlText.match(/class="ci-address"[\s\S]*?href=[^>]*>([^<]+)/i);
        if (addressMatch) {
          address = addressMatch[1].trim();
        }
      }
    } catch (e) {
      console.log('[Outreach] Error fetching contact info overlay:', e.message);
    }
    return { phone, email, address };
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'PING') {
      sendResponse({ status: 'PONG', platform: 'LINKEDIN' });
      return true;
    }

    if (request.action === 'STOP_SCRAPING') {
      shouldStop = true;
      sendResponse({ status: 'STOPPING' });
      return true;
    }

    if (request.action === 'START_LINKEDIN_SCRAPING') {
      if (isScraping) {
        sendResponse({ status: 'ALREADY_RUNNING' });
        return true;
      }

      const targetCount = parseInt(request.targetCount, 10) || 30;
      startLinkedInScraping(targetCount);
      sendResponse({ status: 'STARTED' });
      return true;
    }
  });

  async function startLinkedInScraping(targetCount) {
    isScraping = true;
    shouldStop = false;

    // Detect search query from LinkedIn search bar
    let searchQuery = '';
    const searchInput = document.querySelector('input.search-global-typeahead__input');
    if (searchInput && searchInput.value) {
      searchQuery = searchInput.value.trim();
    } else {
      const match = window.location.href.match(/[?&]keywords=([^&]+)/);
      if (match) searchQuery = decodeURIComponent(match[1].replace(/\+/g, ' '));
    }

    const collectedLeads = new Map();
    let pageNum = 1;

    chrome.runtime.sendMessage({
      action: 'SCRAPE_PROGRESS',
      count: 0,
      target: targetCount,
      status: 'Scanning LinkedIn profiles on page...',
    });

    while (!shouldStop && collectedLeads.size < targetCount) {
      console.log('[Outreach] Starting search card scan...');

      // Collect all profile link elements directly on the page
      // On LinkedIn search, each candidate card has an anchor tag leading to their profile /in/slug
      const allInLinks = Array.from(document.querySelectorAll('a[href*="/in/"]'));
      console.log(`[Outreach] Found ${allInLinks.length} raw profile links on page.`);

      // Group links by their candidate card or distinct profile URL
      const candidateCards = new Map();

      for (const link of allInLinks) {
        const rawHref = link.href || '';
        const cleanUrl = rawHref.split('?')[0].replace(/\/+$/, '');
        if (!cleanUrl.includes('/in/') || cleanUrl.endsWith('/in') || cleanUrl.includes('/overlay/')) continue;

        // Find the outermost result container for this link
        const card = link.closest(
          'li, div[data-view-name*="result"], div[data-chameleon-result-urn], div.scaffold-layout__list-item, div.entity-result'
        ) || link.parentElement?.parentElement;

        if (card && !candidateCards.has(cleanUrl)) {
          candidateCards.set(cleanUrl, { card, link, cleanUrl });
        }
      }

      console.log(`[Outreach] Identified ${candidateCards.size} unique candidate cards.`);

      if (candidateCards.size === 0) {
        window.scrollBy(0, 600);
        await sleep(1500);
      }

      for (const [cleanUrl, { card, link }] of candidateCards) {
        if (collectedLeads.size >= targetCount || shouldStop) break;
        if (collectedLeads.has(cleanUrl)) continue;

        try {
          // Extract Name
          let fullName = '';
          const nameSpan = card.querySelector(
            'span[aria-hidden="true"], span.actor-name, a.app-aware-link span, div.t-roman span'
          );
          if (nameSpan && nameSpan.innerText.trim()) {
            fullName = nameSpan.innerText.trim();
          } else if (link.innerText && link.innerText.trim()) {
            fullName = link.innerText.trim();
          }

          // Clean up name
          fullName = fullName.split('\n')[0].replace(/·.*$/, '').trim();

          if (!fullName || fullName.toLowerCase().includes('linkedin member')) {
            // Try extracting from card inner text
            const cardLines = (card.innerText || '').split('\n').map(l => l.trim()).filter(Boolean);
            if (cardLines.length > 0 && !cardLines[0].toLowerCase().includes('view')) {
              fullName = cardLines[0].replace(/·.*$/, '').trim();
            }
          }

          if (!fullName) continue;

          // Role / Headline
          let designation = '';
          const headlineEl = card.querySelector(
            'div.t-14.t-black--light, div.t-14.t-normal, .entity-result__primary-subtitle, div.entity-result__summary'
          );
          if (headlineEl) designation = headlineEl.innerText.trim();

          // Location / City
          let city = '';
          const locationEl = card.querySelector(
            'div.t-12.t-black--light, div.t-12.t-normal, .entity-result__secondary-subtitle'
          );
          if (locationEl) city = locationEl.innerText.trim();

          // Company Name extraction
          let companyName = '';
          if (designation.includes(' at ')) {
            const parts = designation.split(' at ');
            designation = parts[0].trim();
            companyName = parts[1].trim();
          } else if (designation.includes(' @ ')) {
            const parts = designation.split(' @ ');
            designation = parts[0].trim();
            companyName = parts[1].trim();
          }

          // Contact details: Phone and Email from card snippet if visible
          let phone = '';
          let email = '';
          const cardText = card.innerText || '';
          const phoneMatch = cardText.match(/(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}/);
          if (phoneMatch) phone = phoneMatch[0];

          const emailMatch = cardText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
          if (emailMatch) email = emailMatch[0];

          // Fetch contact info modal overlay for phone/email/address
          let address = '';
          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Reading contact details for ${fullName}...`,
          });

          const contactData = await fetchProfileContactInfo(cleanUrl);
          if (contactData.phone) phone = contactData.phone;
          if (contactData.email) email = contactData.email;
          if (contactData.address) address = contactData.address;
          await sleep(600); // polite rate limit

          const lead = {
            fullName,
            businessName: fullName,
            designation: designation || 'Professional',
            companyName: companyName || '',
            city: city || 'India',
            address: address || '',
            linkedinUrl: cleanUrl,
            phoneNumber: phone || '',
            email: email || '',
            source: 'LINKEDIN',
            searchQuery: searchQuery || 'LinkedIn Search',
          };

          collectedLeads.set(cleanUrl, lead);
          console.log('[Outreach] Successfully saved candidate:', lead);

          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Found: ${fullName} (${phone || email || 'Profile link saved'})`,
          });
        } catch (cardErr) {
          console.error('[Outreach] Error parsing candidate:', cardErr);
        }
      }

      // Scroll to bottom to trigger next page or dynamic loading
      window.scrollTo(0, document.body.scrollHeight - 400);
      await sleep(1500);

      // If we haven't reached target, try clicking Next Page button
      if (collectedLeads.size < targetCount && !shouldStop) {
        const nextButton = document.querySelector(
          'button[aria-label="Next"], button.artdeco-pagination__button--next'
        );
        if (nextButton && !nextButton.disabled) {
          pageNum++;
          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Navigating to search page ${pageNum}...`,
          });
          nextButton.click();
          await sleep(3500); // wait for page to render
        } else {
          console.log('[Outreach] No more search pages available on LinkedIn.');
          break;
        }
      }
    }

    const leadsArray = Array.from(collectedLeads.values());
    isScraping = false;

    chrome.runtime.sendMessage({
      action: 'SCRAPE_COMPLETE',
      leads: leadsArray,
      searchQuery,
      platform: 'LINKEDIN',
    });
  }
})();
