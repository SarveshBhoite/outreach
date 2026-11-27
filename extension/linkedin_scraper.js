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
    try {
      // LinkedIn contact-info modal URL format: /in/<slug>/overlay/contact-info/
      const cleanUrl = profileUrl.split('?')[0].replace(/\/+$/, '');
      const contactUrl = `${cleanUrl}/overlay/contact-info/`;

      const response = await fetch(contactUrl, {
        method: 'GET',
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9',
          'X-Requested-With': 'XMLHttpRequest'
        },
        credentials: 'include' // uses the user's active LinkedIn session cookie
      });

      if (response.ok) {
        const htmlText = await response.text();

        // 1. Regex search for phone number (+91, Indian 10-digit, or international)
        const phoneMatch = htmlText.match(/(?:Phone|Mobile|tel:)[\s\S]{1,120}?((?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}|\+?\d{10,15})/i) ||
                           htmlText.match(/(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}/);
        if (phoneMatch) {
          phone = phoneMatch[1] || phoneMatch[0];
          phone = phone.replace(/[^\d+]/g, '').trim();
        }

        // 2. Regex search for email address
        const emailMatch = htmlText.match(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
                           htmlText.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (emailMatch) {
          email = emailMatch[1] || emailMatch[0];
        }
      }
    } catch (e) {
      console.log('[Outreach] Error fetching contact info overlay:', e.message);
    }
    return { phone, email };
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
      // Find all profile search result cards
      const resultCards = document.querySelectorAll(
        'li.reusable-search__result-container, div.entity-result, div[data-chameleon-result-urn]'
      );

      if (resultCards.length === 0) {
        // Try scrolling to load
        window.scrollBy(0, 600);
        await sleep(1500);
      }

      for (const card of resultCards) {
        if (collectedLeads.size >= targetCount || shouldStop) break;

        try {
          // Profile Link & Name
          const titleLink = card.querySelector('a.app-aware-link, a[href*="/in/"]');
          if (!titleLink) continue;

          const rawHref = titleLink.href || '';
          const cleanUrl = rawHref.split('?')[0];
          if (!cleanUrl.includes('/in/')) continue;

          let fullName = '';
          const nameSpan = card.querySelector(
            'span[dir="ltr"] span[aria-hidden="true"], span.entity-result__title-text a span, span.actor-name'
          );
          if (nameSpan) {
            fullName = nameSpan.innerText.trim();
          } else {
            fullName = titleLink.innerText.trim();
          }

          // Clean up LinkedIn Member placeholders
          if (!fullName || fullName.toLowerCase().includes('linkedin member') || collectedLeads.has(cleanUrl)) {
            continue;
          }

          // Role / Headline
          let designation = '';
          const headlineEl = card.querySelector(
            '.entity-result__primary-subtitle, .search-result__snippets, div.t-14.t-black--light'
          );
          if (headlineEl) designation = headlineEl.innerText.trim();

          // Location / City
          let city = '';
          const locationEl = card.querySelector('.entity-result__secondary-subtitle, div.t-12.t-black--light');
          if (locationEl) city = locationEl.innerText.trim();

          // Company Name extraction from headline if format: "Role at Company"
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

          // Check card snippet for phone or email if visible
          let phone = '';
          let email = '';
          const cardText = card.innerText;
          const phoneMatch = cardText.match(/(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}/);
          if (phoneMatch) phone = phoneMatch[0];

          const emailMatch = cardText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
          if (emailMatch) email = emailMatch[0];

          // If not visible directly on card snippet, fetch the LinkedIn contact-info overlay
          if (!phone || !email) {
            chrome.runtime.sendMessage({
              action: 'SCRAPE_PROGRESS',
              count: collectedLeads.size,
              target: targetCount,
              status: `Inspecting Contact info for ${fullName}...`,
            });
            const contactData = await fetchProfileContactInfo(cleanUrl);
            if (!phone && contactData.phone) phone = contactData.phone;
            if (!email && contactData.email) email = contactData.email;
            await sleep(800); // graceful delay to respect LinkedIn rate limits
          }

          const lead = {
            fullName,
            businessName: fullName,
            designation: designation || 'Professional',
            companyName: companyName || '',
            city: city || 'India',
            linkedinUrl: cleanUrl,
            phoneNumber: phone || '',
            email: email || '',
            source: 'LINKEDIN',
            searchQuery: searchQuery || 'LinkedIn Search',
          };

          collectedLeads.set(cleanUrl, lead);

          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Extracted: ${fullName} (${designation.slice(0, 30)})`,
          });
        } catch (cardErr) {
          console.error('[Outreach] Error parsing LinkedIn profile card:', cardErr);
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
