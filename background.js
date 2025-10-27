// background.js - Opens the extension in a side panel on the right

// Listen for clicks on the extension icon
chrome.action.onClicked.addListener(async (tab) => {
	// Open the side panel for the current window
	await chrome.sidePanel.open({ windowId: tab.windowId });
});
