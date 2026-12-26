// SPDX-License-Identifier: AGPL-3.0-or-later
// The menu on the left, the search field, and which page is open.
(() => {
  'use strict';

  const { h, icon, pages } = window.Sandook;
  const app = document.querySelector('#sandook');
  const side = app.querySelector('.side');
  const outlet = app.querySelector('.page');
  const isAdmin = app.dataset.admin === 'true';

  const MENU = [
    ['', 'Timeline', 'timeline'],
    ['people', 'People', 'people'],
    ['albums', 'Albums', 'albums'],
    ['map', 'Map', 'map'],
    ['favourites', 'Favourites', 'heart'],
    ['videos', 'Videos', 'video'],
    ['folders', 'Folders', 'folder'],
  ];
  const ADMIN = [
    ['tasks', 'Background tasks', 'tasks'],
    ['set-videos', 'Videos', 'film'],
    ['set-thumbnails', 'Thumbnails', 'picture'],
    ['schedules', 'Schedules', 'moon'],
    ['types', 'File types', 'file'],
  ];
  const PARENTS = { person: 'people', album: 'albums' };

  const field = h('input', { type: 'search', placeholder: 'Search your photos', 'aria-label': 'Search your photos', maxlength: 200 });
  const makeLinks = (items) => items.map(([id, label, picture]) => h('a', { href: `#${id}`, 'data-id': id }, icon(picture), label));
  side.append(
    h(
      'form',
      {
        role: 'search',
        onsubmit: (event) => {
          event.preventDefault();
          const text = field.value.trim();
          window.location.hash = text ? `search-${encodeURIComponent(text)}` : '';
        },
      },
      field,
    ),
    ...makeLinks(MENU),
    ...(isAdmin ? [h('h2', {}, 'Administration'), ...makeLinks(ADMIN)] : []),
  );

  /** `#album-1234` is the page "album" with "1234". */
  const readAddress = () => {
    const text = window.location.hash.slice(1);
    const found = text.match(/^(person|album|search)-(.+)$/);
    if (found) {
      try {
        return { name: found[1], detail: decodeURIComponent(found[2]) };
      } catch {
        return { name: 'timeline' };
      }
    }
    return { name: text && Object.hasOwn(pages, text) ? text : 'timeline' };
  };

  let close;
  let turn = 0;
  const open = async () => {
    const mine = ++turn;
    close?.();
    close = undefined;
    const { name, detail } = readAddress();
    const current = PARENTS[name] ?? (name === 'timeline' ? '' : name);
    for (const link of side.querySelectorAll('a')) {
      if (link.dataset.id === current) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    }
    field.value = name === 'search' ? detail : '';
    // Each page gets its own place, so a slow page that is no longer wanted can't write into the next one.
    const page = h('div', { class: `sheet sheet-${name}` });
    outlet.replaceChildren(page);
    page.append(h('p', { class: 'loading', role: 'status' }, 'Loading'));
    try {
      const done = await pages[name](page, detail);
      page.querySelector(':scope > .loading')?.remove();
      if (mine === turn) {
        close = done;
      } else {
        done?.();
      }
    } catch (error) {
      console.error(error);
      page.replaceChildren(h('p', { class: 'problem' }, error.status === 404 ? 'This is no longer there.' : 'This page could not be loaded.'), h('button', { type: 'button', class: 'plain', onclick: open }, 'Try again'));
    }
  };

  window.Sandook.reload = open;
  window.addEventListener('hashchange', open);
  void open();
})();
