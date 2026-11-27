// maps_scraper.js - Injected into Google Maps tabs
(function () {
  console.log('[Outreach Extractor] Google Maps scraper ready.');

  let isScraping = false;
  let shouldStop = false;

  // Helper sleep
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Find scrollable feed container on Google Maps
  function getFeedElement() {
    // Check multiple potential selectors used by Google Maps
    const candidates = [
      'div[role="feed"]',
      'div[aria-label*="Results for"]',
      'div[aria-label*="results"]',
      '.m6QErb.DxyBCb.kA9KIf.dS8AEf',
      '.m6QErb[aria-label]',
      'div.m6QErb'
    ];

    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el && (el.scrollHeight > el.clientHeight || el.querySelector('div.Nv2PK, a.hfpxzc'))) {
        return el;
      }
    }

    // Fallback: search for parent container of any Nv2PK listing card
    const anyCard = document.querySelector('div.Nv2PK, a.hfpxzc, div[data-result-index]');
    if (anyCard) {
      let p = anyCard.parentElement;
      while (p && p !== document.body) {
        if (p.scrollHeight > 500) return p;
        p = p.parentElement;
      }
    }

    return document.querySelector('div[role="feed"]') || document.body;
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

      // Scan all card elements in the feed or on document
      const cards = (feed ? feed.querySelectorAll('div.Nv2PK, div.THOPZb, a.hfpxzc') : []) || [];
      const fallbackCards = cards.length > 0 ? cards : document.querySelectorAll('div.Nv2PK, a.hfpxzc');

      for (const card of fallbackCards) {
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
            const heading = card.querySelector('.qBF1Pd, .fontHeadlineSmall, div.fontTitleSmall');
            if (heading) name = heading.innerText.trim();
          }

          if (!name || collectedLeads.has(name)) continue;

          // Rating & Reviews
          const ratingEl = card.querySelector('span.MW4etd, span.ceNzKf');
          if (ratingEl) rating = parseFloat(ratingEl.innerText.trim()) || null;

          const reviewsEl = card.querySelector('span.UY7F9, span[aria-label*="reviews"]');
          if (reviewsEl) {
            const revText = reviewsEl.innerText.replace(/[^\d]/g, '');
            if (revText) reviews = parseInt(revText, 10);
          }

          // Extract phone number from all text, attributes, or aria-labels
          const cardAllText = card.innerText || '';

          // 1. Regex check on full card text for Indian phone patterns
          // Handles: 091300 27205, 020 12345678, +91 98765 43210, 09876543210, 9876543210, etc.
          const phoneRegex = /(?:(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}|0\d{2,4}[\s.-]?\d{5,8}|\+?\d{10,12})/g;
          const phoneMatches = cardAllText.match(phoneRegex);
          if (phoneMatches) {
            for (const match of phoneMatches) {
              const digitsOnly = match.replace(/[^\d]/g, '');
              // Ensure it's not a pin code (like 411033) or a rating/review count
              if (digitsOnly.length >= 10 && digitsOnly.length <= 13) {
                phone = match.trim();
                break;
              }
            }
          }

          // 2. Also inspect tel: links or action buttons if present
          if (!phone) {
            const telLink = card.querySelector('a[href^="tel:"], button[data-tooltip*="phone" i], button[aria-label*="phone" i]');
            if (telLink) {
              const hrefVal = telLink.getAttribute('href') || telLink.getAttribute('aria-label') || '';
              const cleanHref = hrefVal.replace(/[^\d+]/g, '');
              if (cleanHref.length >= 10) phone = cleanHref;
            }
          }

          // Address, Category from text rows
          const textRows = card.querySelectorAll('.W4Efsb, .W4Efsb > span, div.UaQ4mc');
          textRows.forEach((row) => {
            const txt = row.innerText.trim();
            if (!txt) return;

            if (txt.includes('·')) {
              const parts = txt.split('·');
              if (!category && parts[0]) category = parts[0].trim();
              if (parts[1]) address = parts[1].trim();
            } else if (!category && txt.length < 35 && !/\d/.test(txt)) {
              category = txt;
            } else if (!address && /\b(road|lane|nagar|wadi|pune|street|opposite|near|bldg|chowk|floor)\b/i.test(txt)) {
              address = txt;
            }
          });

          // Website icon button if present
          const websiteBtn = card.querySelector('a[data-value="Website"], a[aria-label*="website" i]');
          if (websiteBtn) website = websiteBtn.href || '';

          // STRICT FILTER: If no phone number is found on this business, discard it!
          // We only save leads that have a valid contact number.
          if (!phone) {
            continue;
          }

          const lead = {
            businessName: name,
            phoneNumber: phone,
            address: address || '',
            websiteUrl: website || '',
            googleRating: rating,
            searchQuery: searchQuery || 'Google Maps Search',
          };

          collectedLeads.set(name, lead);

          chrome.runtime.sendMessage({
            action: 'SCRAPE_PROGRESS',
            count: collectedLeads.size,
            target: targetCount,
            status: `Collected: ${name} (${phone})`,
          });
        } catch (cardErr) {
          console.error('[Outreach] Error parsing card:', cardErr);
        }
      }

      // Scroll the container down
      if (feed && feed !== document.body) {
        feed.scrollTop += 800;
        feed.scrollBy(0, 1000);
      }
      // Also scroll the last visible card into view to force Google Maps to render next batch
      const allRendered = document.querySelectorAll('div.Nv2PK');
      if (allRendered.length > 0) {
        allRendered[allRendered.length - 1].scrollIntoView({ behavior: 'smooth', block: 'end' });
      }

      await sleep(2000);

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
