// background.js - Opens the extension in a persistent window instead of a popup

let extensionWindowId = null;

// Listen for clicks on the extension icon
chrome.action.onClicked.addListener(async () => {
  // Check if the window is already open
  if (extensionWindowId !== null) {
    try {
      // Try to focus the existing window
      await chrome.windows.update(extensionWindowId, { focused: true });
      return;
    } catch (e) {
      // Window was closed, so we'll create a new one
      extensionWindowId = null;
    }
  }

  // Create a new window with the popup.html
  const window = await chrome.windows.create({
    url: chrome.runtime.getURL('popup.html'),
    type: 'popup',
    width: 600,
    height: 700,
    focused: true
  });

  extensionWindowId = window.id;
});

// Clean up when the window is closed
chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === extensionWindowId) {
    extensionWindowId = null;
  }
});
