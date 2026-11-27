// popup.js - Controller for Extension UI
document.addEventListener('DOMContentLoaded', async () => {
  const platformStatus = document.getElementById('platformStatus');
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const leadCountInput = document.getElementById('leadCount');
  const serverUrlInput = document.getElementById('serverUrl');
  const accountBox = document.getElementById('accountBox');
  const userEmailDisplay = document.getElementById('userEmailDisplay');
  const changeAccountBtn = document.getElementById('changeAccountBtn');
  const accountInputBox = document.getElementById('accountInputBox');
  const userEmailInput = document.getElementById('userEmailInput');
  const saveAccountBtn = document.getElementById('saveAccountBtn');
  const progressBox = document.getElementById('progressBox');
  const progressText = document.getElementById('progressText');
  const progressStatus = document.getElementById('progressStatus');
  const resultsBox = document.getElementById('resultsBox');
  const resultsCount = document.getElementById('resultsCount');
  const syncBtn = document.getElementById('syncBtn');
  const downloadCsvBtn = document.getElementById('downloadCsvBtn');

  let currentPlatform = null;
  let activeTabId = null;
  let latestLeads = [];
  let latestQuery = '';
  let currentUserEmail = '';

  // Load saved config & user account
  chrome.storage.local.get(['serverUrl', 'leadCount', 'userEmail'], (data) => {
    if (data.serverUrl) serverUrlInput.value = data.serverUrl;
    if (data.leadCount) leadCountInput.value = data.leadCount;
    if (data.userEmail) {
      currentUserEmail = data.userEmail;
      userEmailDisplay.innerText = currentUserEmail;
      userEmailInput.value = currentUserEmail;
      changeAccountBtn.innerText = 'Change';
    } else {
      userEmailDisplay.innerText = 'Not Set (Click to link)';
      changeAccountBtn.innerText = 'Set Account';
    }
  });

  // Account switch handlers
  changeAccountBtn.addEventListener('click', () => {
    accountInputBox.style.display = accountInputBox.style.display === 'none' ? 'block' : 'none';
  });

  saveAccountBtn.addEventListener('click', () => {
    const val = userEmailInput.value.trim();
    if (!val || !val.includes('@')) {
      alert('Please enter a valid email address.');
      return;
    }
    currentUserEmail = val;
    userEmailDisplay.innerText = val;
    changeAccountBtn.innerText = 'Change';
    chrome.storage.local.set({ userEmail: val });
    accountInputBox.style.display = 'none';
  });

  serverUrlInput.addEventListener('change', () => {
    chrome.storage.local.set({ serverUrl: serverUrlInput.value.trim() });
  });

  leadCountInput.addEventListener('change', () => {
    chrome.storage.local.set({ leadCount: leadCountInput.value });
  });

  // Query active tab to detect Google Maps vs LinkedIn
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id) {
    activeTabId = tab.id;
    const url = tab.url || '';

    if (url.includes('google.com/maps') || url.includes('google.co.in/maps')) {
      currentPlatform = 'GOOGLE_MAPS';
      platformStatus.className = 'platform-status status-maps';
      platformStatus.innerText = '📍 Google Maps Detected';
      startBtn.disabled = false;
      startBtn.innerText = '🚀 Scrape Google Maps Leads';
    } else if (url.includes('linkedin.com/search') || url.includes('linkedin.com/in/')) {
      currentPlatform = 'LINKEDIN';
      platformStatus.className = 'platform-status status-linkedin';
      platformStatus.innerText = '💼 LinkedIn Search Detected';
      startBtn.disabled = false;
      startBtn.innerText = '🚀 Scrape LinkedIn Decision Makers';
    } else {
      platformStatus.className = 'platform-status status-inactive';
      platformStatus.innerText = '⚠️ Please open Google Maps or LinkedIn Search';
      startBtn.disabled = true;
      startBtn.innerText = 'Open Maps or LinkedIn to Start';
    }
  }

  // Listen for progress and complete messages from content scripts
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === 'SCRAPE_PROGRESS') {
      progressBox.style.display = 'block';
      progressText.innerText = `Scraped: ${msg.count} / ${msg.target} leads`;
      if (msg.status) progressStatus.innerText = msg.status;
    } else if (msg.action === 'SCRAPE_ERROR') {
      alert(`Scraper Error: ${msg.error}`);
      stopBtn.style.display = 'none';
      startBtn.style.display = 'flex';
      progressBox.style.display = 'none';
    } else if (msg.action === 'SCRAPE_COMPLETE') {
      latestLeads = msg.leads || [];
      latestQuery = msg.searchQuery || '';
      stopBtn.style.display = 'none';
      startBtn.style.display = 'flex';
      progressBox.style.display = 'none';

      resultsBox.style.display = 'block';
      resultsCount.innerText = `🎉 Successfully scraped ${latestLeads.length} leads!`;
    }
  });

  // Start Scraping
  startBtn.addEventListener('click', async () => {
    const targetCount = parseInt(leadCountInput.value, 10) || 50;
    resultsBox.style.display = 'none';
    progressBox.style.display = 'block';
    progressText.innerText = `Initializing scraper (Target: ${targetCount})...`;
    progressStatus.innerText = 'Communicating with page...';

    startBtn.style.display = 'none';
    stopBtn.style.display = 'flex';

    const scriptFile = currentPlatform === 'GOOGLE_MAPS' ? 'maps_scraper.js' : 'linkedin_scraper.js';
    const actionName = currentPlatform === 'GOOGLE_MAPS' ? 'START_MAPS_SCRAPING' : 'START_LINKEDIN_SCRAPING';

    try {
      // Ensure the content script is active by injecting it on-demand
      await chrome.scripting.executeScript({
        target: { tabId: activeTabId },
        files: [scriptFile]
      });
    } catch (injErr) {
      console.log('Script injection note:', injErr);
    }

    // Send the start command
    chrome.tabs.sendMessage(activeTabId, {
      action: actionName,
      targetCount,
    }, (response) => {
      if (chrome.runtime.lastError) {
        progressStatus.innerText = `Connecting: ${chrome.runtime.lastError.message}. Please refresh the Google Maps tab.`;
      } else if (response && response.status) {
        progressStatus.innerText = `Status: ${response.status}...`;
      }
    });
  });

  // Stop Scraping
  stopBtn.addEventListener('click', () => {
    chrome.tabs.sendMessage(activeTabId, { action: 'STOP_SCRAPING' });
    stopBtn.style.display = 'none';
    startBtn.style.display = 'flex';
  });

  // Sync Leads to Outreach Server
  syncBtn.addEventListener('click', async () => {
    if (latestLeads.length === 0) {
      alert('No leads available to sync.');
      return;
    }

    if (!currentUserEmail) {
      alert('Please click "Set Account" at the top and enter your Outreach account email first.');
      accountInputBox.style.display = 'block';
      userEmailInput.focus();
      return;
    }

    const serverUrl = serverUrlInput.value.replace(/\/+$/, '');
    syncBtn.innerText = '⏳ Syncing to Outreach...';
    syncBtn.disabled = true;

    try {
      const res = await fetch(`${serverUrl}/api/extension/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: currentPlatform,
          searchQuery: latestQuery,
          userEmail: currentUserEmail,
          leads: latestLeads,
        }),
      });

      const data = await res.json();
      if (data.success) {
        alert(`Success! ${data.message}\nCheck your Outreach Leads CRM table.`);
      } else {
        alert(`Failed to sync: ${data.error || 'Server error'}`);
      }
    } catch (err) {
      alert(`Network error connecting to ${serverUrl}: ${err.message}`);
    } finally {
      syncBtn.innerText = '☁️ Push to Outreach Dashboard';
      syncBtn.disabled = false;
    }
  });

  // Download Direct CSV (with clean, minimal columns based on platform)
  downloadCsvBtn.addEventListener('click', () => {
    if (latestLeads.length === 0) return;

    let headers = [];
    let rows = [];

    if (currentPlatform === 'GOOGLE_MAPS') {
      // Clean Maps Columns: Name, Phone / WhatsApp, Address, Website, Google Rating, Search Query
      headers = [
        'Business Name',
        'Phone / WhatsApp',
        'Address',
        'Website',
        'Google Rating',
        'Search Query',
      ];

      rows = latestLeads.map((l) => {
        const phoneVal = l.phoneNumber || l.formattedPhone || '';
        const safePhone = phoneVal ? `="${phoneVal.replace(/"/g, '""')}"` : '""';

        return [
          `"${(l.businessName || '').replace(/"/g, '""')}"`,
          safePhone,
          `"${(l.address || '').replace(/"/g, '""')}"`,
          `"${(l.websiteUrl || '').replace(/"/g, '""')}"`,
          `"${l.googleRating || ''}"`,
          `"${(latestQuery || '').replace(/"/g, '""')}"`,
        ].join(',');
      });
    } else {
      // Clean LinkedIn Columns: Name, Phone / WhatsApp, Email, LinkedIn Profile, Search Query
      headers = [
        'Full Name',
        'Phone / WhatsApp',
        'Email',
        'LinkedIn Profile URL',
        'Search Query',
      ];

      rows = latestLeads.map((l) => {
        const phoneVal = l.phoneNumber || l.formattedPhone || '';
        const safePhone = phoneVal ? `="${phoneVal.replace(/"/g, '""')}"` : '""';

        return [
          `"${(l.fullName || l.businessName || '').replace(/"/g, '""')}"`,
          safePhone,
          `"${(l.email || '').replace(/"/g, '""')}"`,
          `"${(l.linkedinUrl || '').replace(/"/g, '""')}"`,
          `"${(latestQuery || '').replace(/"/g, '""')}"`,
        ].join(',');
      });
    }

    const csvContent = [headers.join(','), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `outreach_${currentPlatform.toLowerCase()}_leads.csv`;
    link.click();
    URL.revokeObjectURL(url);
  });
});
