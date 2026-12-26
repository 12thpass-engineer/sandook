// SPDX-License-Identifier: AGPL-3.0-or-later
// Other words for a few texts, given in the same way as a translation. A real translation still goes first.
(() => {
  'use strict';

  const WORDS = {
    settings: { 'Nextcloud profile': 'Profile', 'Choose from Nextcloud Files': 'Choose from Files' },
    notifications: { 'Play sound when a call started (requires Nextcloud Talk)': 'Play sound when a call started' },
  };
  const known = (window._oc_l10n_registry_translations ??= {});
  for (const [app, words] of Object.entries(WORDS)) {
    known[app] = { ...words, ...known[app] };
  }
})();
