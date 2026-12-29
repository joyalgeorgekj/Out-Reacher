// Lets the dashboard wake the sender immediately
window.addEventListener('or-send', () => chrome.runtime.sendMessage('send'));
