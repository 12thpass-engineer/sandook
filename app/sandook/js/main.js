// SPDX-License-Identifier: AGPL-3.0-or-later
(() => {
  'use strict';

  const photos = `${OC.getRootPath()}/photos-api`;
  const state = document.querySelector('#sandook-state');
  const days = document.querySelector('#sandook-days');

  const get = async (route) => {
    const response = await fetch(photos + route);
    if (!response.ok) {
      throw new Error(`${route}: ${response.status}`);
    }
    return response.json();
  };

  const show = async () => {
    const session = await fetch(OC.generateUrl('/apps/sandook/session'), { method: 'POST', headers: { requesttoken: OC.requestToken } });
    if (!session.ok) {
      throw new Error(`session: ${session.status}`);
    }
    const buckets = await get('/timeline/buckets?withPartners=true');
    let total = 0;
    for (const { timeBucket, count } of buckets) {
      const { id, localDateTime = [], fileCreatedAt = [] } = await get(`/timeline/bucket?withPartners=true&timeBucket=${encodeURIComponent(timeBucket)}`);
      const dates = id.map((_, index) => String(localDateTime[index] ?? fileCreatedAt[index] ?? timeBucket).slice(0, 10));
      for (const date of new Set(dates)) {
        const title = document.createElement('h3');
        title.textContent = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        const row = document.createElement('div');
        row.className = 'day';
        for (const photo of id.filter((_, index) => dates[index] === date)) {
          const image = document.createElement('img');
          image.loading = 'lazy';
          image.alt = '';
          image.src = `${photos}/assets/${photo}/thumbnail`;
          row.append(image);
        }
        days.append(title, row);
      }
      total += count;
    }
    state.textContent = total === 1 ? '1 photo or video' : `${total} photos and videos`;
  };

  show().catch((error) => {
    console.error(error);
    state.textContent = 'Your photos could not be loaded. Reload the page to try again.';
  });
})();