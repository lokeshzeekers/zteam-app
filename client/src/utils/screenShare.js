// One place that starts screen sharing for 1:1/group calls AND meetings, and turns every
// failure into a message a person can act on.
//
// Where it works: desktop browsers and the Zteam desktop app (v1.0.14 or newer).
// Where it can't: phone browsers and the Android app's WebView don't offer screen capture at all
// (there is no getDisplayMedia on them) - those can still WATCH someone else's shared screen.

export class ScreenShareError extends Error {
  constructor(message, { silent = false } = {}) {
    super(message);
    this.name = 'ScreenShareError';
    this.silent = silent; // true = the person simply cancelled; show nothing
  }
}

const isDesktopApp = () => typeof window !== 'undefined' && !!window.zteamDesktop;
const isMobileDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

export function canShareScreen() {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

// Old installers shipped without the screen-capture handler, so the browser engine inside them answers
// "Not supported". The new preload advertises screenShare: true; its absence means "update the app".
function desktopAppNeedsUpdate() {
  return isDesktopApp() && !window.zteamDesktop.screenShare;
}

export async function startScreenShare() {
  if (desktopAppNeedsUpdate()) {
    throw new ScreenShareError('Screen sharing needs the latest Zteam desktop app. Please update Zteam (or reinstall it from the latest release) and try again.');
  }
  if (!canShareScreen()) {
    throw new ScreenShareError(isMobileDevice()
      ? 'Phones cannot share their screen from this app. You can still watch anyone who shares theirs.'
      : 'Screen sharing is not available in this browser. Use Chrome, Edge or the Zteam desktop app.');
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
    if (!stream.getVideoTracks()[0]) {
      stream.getTracks().forEach((t) => t.stop());
      throw new ScreenShareError('No screen was selected.', { silent: true });
    }
    return stream;
  } catch (err) {
    if (err instanceof ScreenShareError) throw err;
    if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
      // Picker closed / permission refused. On macOS this also happens when Screen Recording is off for the app.
      throw new ScreenShareError('Screen sharing was cancelled or blocked. If you did not cancel it, allow screen recording for Zteam in your system privacy settings.', { silent: err.name === 'AbortError' });
    }
    if (err?.name === 'NotSupportedError') {
      throw new ScreenShareError(isDesktopApp()
        ? 'Screen sharing needs the latest Zteam desktop app. Please update Zteam and try again.'
        : 'Screen sharing is not supported by this browser.');
    }
    throw new ScreenShareError(err?.message || 'Could not start screen sharing.');
  }
}
