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

      // Find all main search result containers (each candidate is in an entity result card)
      let candidateCards = Array.from(document.querySelectorAll(
        'li.reusable-search__result-container, div[data-view-name*="result"], div[data-chameleon-result-urn], div.scaffold-layout__list-item'
      ));

      // Fallback: if class names are obfuscated, find the parent li/div of primary profile links
      if (candidateCards.length === 0) {
        const primaryLinks = Array.from(document.querySelectorAll('a[href*="/in/"]')).filter(
          a => !a.closest('.entity-result__social-action, .search-snippets, div.t-12, div.t-black--light') &&
               !a.innerText.includes('mutual connection')
        );
        const cardSet = new Set();
        primaryLinks.forEach(link => {
          const c = link.closest('li, div.scaffold-layout__list-item') || link.parentElement?.parentElement;
          if (c) cardSet.add(c);
        });
        candidateCards = Array.from(cardSet);
      }

      console.log(`[Outreach] Identified ${candidateCards.length} candidate result cards.`);

      if (candidateCards.length === 0) {
        window.scrollBy(0, 600);
        await sleep(1500);
      }

      for (const card of candidateCards) {
        if (collectedLeads.size >= targetCount || shouldStop) break;

        try {
          // IMPORTANT: Find the PRIMARY candidate link in the title header
          // Ignore mutual connection links (like Navin Kumar, Taufik Ansari, AkashRao Vichare)
          const allLinks = Array.from(card.querySelectorAll('a[href*="/in/"]'));
          const primaryTitleLink = allLinks.find(a => {
            // Must NOT be inside a mutual connections footer, snippet, or social subtext
            const isMutual = a.closest(
              '.entity-result__simple-insight, .entity-result__badge, .reusable-search__insight, div[data-view-name*="insight"], .search-result__snippets, .t-12'
            ) || a.innerText.includes('mutual') || a.parentElement?.innerText?.includes('mutual connection');
            return !isMutual;
          });

          if (!primaryTitleLink) continue;

          const rawHref = primaryTitleLink.href || '';
          const cleanUrl = rawHref.split('?')[0].replace(/\/+$/, '');
          if (!cleanUrl.includes('/in/') || cleanUrl.endsWith('/in') || cleanUrl.includes('/overlay/')) continue;
          if (collectedLeads.has(cleanUrl)) continue;

          // Extract PRIMARY candidate's Name (from the title heading, not mutual connection snippets)
          let fullName = '';
          const nameContainer = primaryTitleLink.querySelector('span[aria-hidden="true"], span.actor-name') ||
                                card.querySelector('.entity-result__title-text a span[aria-hidden="true"], .entity-result__title a');

          if (nameContainer && nameContainer.innerText.trim()) {
            fullName = nameContainer.innerText.trim();
          } else {
            fullName = primaryTitleLink.innerText.trim();
          }

          // Clean up name (remove '· 2nd', trailing degree signs, and newline garbage)
          fullName = fullName.split('\n')[0].replace(/·.*$/, '').replace(/â¢.*$/, '').trim();

          if (!fullName || fullName.toLowerCase().includes('linkedin member') || fullName.toLowerCase().includes('mutual connection')) {
            continue;
          }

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

          // STRICT FILTER: If neither phone nor email is present, discard the candidate!
          // We only save leads that have an actionable contact number or email.
          if (!phone && !email) {
            console.log(`[Outreach] Skipping ${fullName}: no phone or email available.`);
            continue;
          }

          const lead = {
            fullName,
            businessName: fullName,
            phoneNumber: phone || '',
            email: email || '',
            linkedinUrl: cleanUrl,
            source: 'LINKEDIN',
            searchQuery: searchQuery || 'LinkedIn Search',
          };

          collectedLeads.set(cleanUrl, lead);
          console.log('[Outreach] Successfully saved candidate with contact:', lead);

          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Collected: ${fullName} (${phone || email})`,
          });
        } catch (cardErr) {
          console.error('[Outreach] Error parsing candidate:', cardErr);
        }
      }

      // Scroll down smoothly to render all results and bring pagination bar into view
      window.scrollTo(0, document.body.scrollHeight - 300);
      await sleep(1500);

      // If we haven't reached target, navigate to Next Page
      if (collectedLeads.size < targetCount && !shouldStop) {
        // Look for multiple modern LinkedIn "Next" button patterns
        const nextButton = (
          document.querySelector('button[aria-label="Next"]') ||
          document.querySelector('button.artdeco-pagination__button--next') ||
          Array.from(document.querySelectorAll('button span, li.artdeco-pagination__indicator--number button')).find(
            el => el.innerText.trim().toLowerCase() === 'next'
          )?.closest('button') ||
          // Fallback to the specific numbered page button: pageNum + 1
          document.querySelector(`button[aria-label="Page ${pageNum + 1}"]`)
        );

        if (nextButton && !nextButton.disabled && !nextButton.classList.contains('artdeco-button--disabled')) {
          pageNum++;
          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Navigating to search page ${pageNum}... (${collectedLeads.size}/${targetCount} collected)`,
          });

          // Scroll into view and click
          nextButton.scrollIntoView({ behavior: 'smooth', block: 'center' });
          await sleep(500);
          nextButton.click();

          // Wait for LinkedIn to load and render the next batch of candidates
          await sleep(4000);
          window.scrollTo(0, 0); // scroll to top of new page
          await sleep(1000);
        } else {
          // If no next button is found via DOM click, navigate via URL pagination parameter
          try {
            const currentUrl = new URL(window.location.href);
            const currentPageParam = parseInt(currentUrl.searchParams.get('page') || '1', 10);
            const nextPageNum = currentPageParam + 1;

            if (nextPageNum <= 100) { // LinkedIn supports up to 100 pages
              currentUrl.searchParams.set('page', String(nextPageNum));
              chrome.runtime.sendMessage({
                action: 'SCRAPE_PROGRESS',
                count: collectedLeads.size,
                target: targetCount,
                status: `Loading page ${nextPageNum} via search URL...`,
              });
              window.location.href = currentUrl.toString();
              return; // page will reload and resume
            }
          } catch (navErr) {
            console.log('[Outreach] Pagination navigation finished:', navErr);
          }
          console.log('[Outreach] End of LinkedIn search pages reached.');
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
