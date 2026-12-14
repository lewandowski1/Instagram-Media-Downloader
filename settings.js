// The button's settings, chosen in the toolbar panel (popup.js) and used on Instagram (content.js). They're
// kept in the browser's sync storage, so they follow the browser's own sync between the user's devices.
(() => {
  const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const SHOW = ['hover', 'always']; // only while the pointer is on the photo or video, or all the time

  globalThis.IMS_SETTINGS = {
    KEY: 'settings',
    CORNERS,
    SHOW,
    normalize: (saved) => ({
      corner: CORNERS.includes(saved?.corner) ? saved.corner : 'top-left',
      show: SHOW.includes(saved?.show) ? saved.show : 'hover',
    }),
  };
})();
