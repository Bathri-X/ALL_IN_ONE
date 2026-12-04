import React, { useState } from 'react';
import { Download, Share, X, Smartphone } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Hide if already running in installed standalone mode
  if (isInstalled) {
    return null;
  }

  // Chromium / Android / Desktop flow
  if (isInstallable) {
    return (
      <button
        id="pwa-install-btn"
        onClick={install}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-surface hover:bg-surface-muted text-fg transition-colors cursor-pointer"
        title="Install the app on this device"
      >
        <Download className="w-3.5 h-3.5 text-fg-muted" />
        <span>Install app</span>
      </button>
    );
  }

  // iOS Safari flow
  if (isIOS) {
    return (
      <>
        <button
          id="pwa-ios-install-btn"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-border bg-surface hover:bg-surface-muted text-fg transition-colors cursor-pointer"
          title="Install on iPhone or iPad"
        >
          <Smartphone className="w-3.5 h-3.5 text-fg-muted" />
          <span>Install app</span>
        </button>

        {showIOSGuide && (
          <div
            id="ios-install-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
          >
            <div className="w-full max-w-sm rounded-xl bg-surface border border-border p-6 shadow-lg text-fg">
              <div className="flex items-center justify-between pb-3 border-b border-border">
                <h3 className="text-base font-semibold text-fg">Install on iPhone or iPad</h3>
                <button
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close"
                  className="p-1 text-fg-muted hover:text-fg rounded-md hover:bg-surface-muted"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-4 space-y-3 text-sm text-fg-muted">
                <div className="flex items-start gap-3 p-3 rounded-lg bg-surface-muted border border-border">
                  <div className="p-2 rounded-md bg-surface text-fg-muted border border-border mt-0.5">
                    <Share className="w-4 h-4" />
                  </div>
                  <div>
                    <strong className="text-fg font-medium block">Step 1</strong>
                    Tap the <strong>Share</strong> button in the bottom Safari toolbar.
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 rounded-lg bg-surface-muted border border-border">
                  <div className="p-2 rounded-md bg-surface text-fg-muted border border-border mt-0.5">
                    <Download className="w-4 h-4" />
                  </div>
                  <div>
                    <strong className="text-fg font-medium block">Step 2</strong>
                    Scroll down and tap <strong>Add to Home Screen</strong>.
                  </div>
                </div>
              </div>

              <button
                id="close-ios-guide-btn"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-md bg-primary hover:bg-primary-hover py-2.5 text-sm font-medium text-on-primary transition-colors"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
