// maps_scraper.js - Injected into Google Maps tabs
(function () {
  console.log('[Outreach Extractor] Google Maps scraper ready.');

  let isScraping = false;
  let shouldStop = false;

  // Helper sleep
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Find scrollable feed container on Google Maps
  function getFeedElement() {
    return (
      document.querySelector('div[role="feed"]') ||
      document.querySelector('.m6QErb.DxyBCb.kA9KIf.dS8AEf') ||
      document.querySelector('div[aria-label*="Results for"]')
    );
  }

  // Parse phone from string or details
  function cleanPhone(raw) {
    if (!raw) return '';
    return raw.replace(/[^\d+]/g, '').trim();
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'PING') {
      sendResponse({ status: 'PONG', platform: 'GOOGLE_MAPS' });
      return true;
    }

    if (request.action === 'STOP_SCRAPING') {
      shouldStop = true;
      sendResponse({ status: 'STOPPING' });
      return true;
    }

    if (request.action === 'START_MAPS_SCRAPING') {
      if (isScraping) {
        sendResponse({ status: 'ALREADY_RUNNING' });
        return true;
      }

      const targetCount = parseInt(request.targetCount, 10) || 50;
      startScraping(targetCount);
      sendResponse({ status: 'STARTED' });
      return true;
    }
  });

  async function startScraping(targetCount) {
    isScraping = true;
    shouldStop = false;

    // Detect search query from URL or search box
    let searchQuery = '';
    const searchInput = document.querySelector('#searchboxinput');
    if (searchInput && searchInput.value) {
      searchQuery = searchInput.value.trim();
    } else {
      const match = window.location.href.match(/\/maps\/search\/([^/@?]+)/);
      if (match) searchQuery = decodeURIComponent(match[1].replace(/\+/g, ' '));
    }

    const feed = getFeedElement();
    if (!feed) {
      chrome.runtime.sendMessage({
        action: 'SCRAPE_ERROR',
        error: 'Could not find Google Maps search results sidebar. Please run a search first on Google Maps.',
      });
      isScraping = false;
      return;
    }

    const collectedLeads = new Map();
    let scrollAttempts = 0;
    const maxScrollAttempts = 300;

    chrome.runtime.sendMessage({
      action: 'SCRAPE_PROGRESS',
      count: 0,
      target: targetCount,
      status: 'Scrolling and collecting listings...',
    });

    while (!shouldStop && collectedLeads.size < targetCount && scrollAttempts < maxScrollAttempts) {
      scrollAttempts++;

      // Scan all card elements in the feed
      const cards = feed.querySelectorAll('div.Nv2PK, div.THOPZb, a.hfpxzc');

      for (const card of cards) {
        if (collectedLeads.size >= targetCount || shouldStop) break;

        try {
          let name = '';
          let placeUrl = '';
          let rating = null;
          let reviews = 0;
          let phone = '';
          let address = '';
          let website = '';
          let category = '';

          // Name and URL
          const linkEl = card.tagName === 'A' ? card : card.querySelector('a.hfpxzc, a[href*="/maps/place/"]');
          if (linkEl) {
            placeUrl = linkEl.href || '';
            name = linkEl.getAttribute('aria-label') || linkEl.innerText || '';
          }

          if (!name) {
            const heading = card.querySelector('.qBF1Pd, .fontHeadlineSmall');
            if (heading) name = heading.innerText.trim();
          }

          if (!name || collectedLeads.has(name)) continue;

          // Rating & Reviews
          const ratingEl = card.querySelector('span.MW4etd');
          if (ratingEl) rating = parseFloat(ratingEl.innerText.trim()) || null;

          const reviewsEl = card.querySelector('span.UY7F9');
          if (reviewsEl) {
            const revText = reviewsEl.innerText.replace(/[^\d]/g, '');
            if (revText) reviews = parseInt(revText, 10);
          }

          // Address, Category, Phone from text rows
          const textRows = card.querySelectorAll('.W4Efsb, .W4Efsb > span');
          textRows.forEach((row) => {
            const txt = row.innerText.trim();
            if (!txt) return;

            // Check if phone number (+91, 0..., or 10-12 digits)
            if (/(?:\+91[\s.-]?)?[6-9]\d{4}[\s.-]?\d{5}/.test(txt) || /(?:0\d{2,4}[\s.-]?)?\d{6,8}/.test(txt)) {
              if (!phone) phone = txt;
            } else if (txt.includes('·')) {
              const parts = txt.split('·');
              if (!category && parts[0]) category = parts[0].trim();
              if (parts[1]) address = parts[1].trim();
            } else if (!category && txt.length < 35 && !/\d/.test(txt)) {
              category = txt;
            }
          });

          // Website icon button if present
          const websiteBtn = card.querySelector('a[data-value="Website"], a[aria-label*="website" i]');
          if (websiteBtn) website = websiteBtn.href || '';

          const lead = {
            businessName: name,
            category: category || 'Local Business',
            address: address || '',
            phoneNumber: phone || '',
            websiteUrl: website || '',
            googleRating: rating,
            reviewCount: reviews,
            googleMapsUrl: placeUrl || window.location.href,
            searchQuery: searchQuery || 'Google Maps Search',
          };

          collectedLeads.set(name, lead);

          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Found: ${name} (${phone || 'No direct phone'})`,
          });
        } catch (cardErr) {
          console.error('[Outreach] Error parsing card:', cardErr);
        }
      }

      // Scroll the container down
      feed.scrollTop = feed.scrollHeight;
      await sleep(1500);

      // Check if end of list reached
      const endOfList = document.querySelector('.HlvSq, .pbTTYe');
      if (endOfList && endOfList.innerText.includes("reached the end")) {
        console.log('[Outreach] End of Google Maps results reached.');
        break;
      }
    }

    const leadsArray = Array.from(collectedLeads.values());
    isScraping = false;

    chrome.runtime.sendMessage({
      action: 'SCRAPE_COMPLETE',
      leads: leadsArray,
      searchQuery,
      platform: 'GOOGLE_MAPS',
    });
  }
})();
