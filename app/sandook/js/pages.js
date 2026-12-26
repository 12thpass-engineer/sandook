// SPDX-License-Identifier: AGPL-3.0-or-later
// The pages for photos: timeline, people, albums, favourites, videos, folders and search.
(() => {
  'use strict';

  const { h, own, photos, ask, askPhotos, count, attempt, confirm, askText, Grid, getDay, fromTimeline, fromList, countPhotos } = window.Sandook;
  const SHARED_ALBUM = 'sandook:shared';

  const openPhoto = (photo, grid) => attempt(() => window.Sandook.openViewer(photo, grid), 'The photo could not be opened.');

  const makeHead = (title, about, ...actions) => {
    const line = h('p', {}, about);
    return { element: h('header', { class: 'head' }, h('div', {}, h('h1', {}, title), line), h('div', { class: 'actions' }, actions)), say: (text) => (line.textContent = text) };
  };

  /** A page with photos under a title. Gives back how to clean up when another page opens. */
  const showPhotos = async (page, source, { head, empty, albumId } = {}) => {
    const grid = new Grid({ scroller: page, onOpen: openPhoto, albumId, onChange: () => head?.say(countPhotos(grid.total)) });
    await grid.show(source);
    head?.say(countPhotos(grid.total));
    page.append(grid.total > 0 ? grid.element : h('p', { class: 'empty' }, empty));
    return () => grid.close();
  };

  /** The viewer only needs to know what comes before and after, so a memory can be a plain list. */
  const makeList = (list) => ({
    getNext: async (id, step) => list[list.findIndex((photo) => photo.id === id) + step],
    update: (id, changes) => Object.assign(list.find((photo) => photo.id === id) ?? {}, changes),
    remove: (ids) => list.splice(0, list.length, ...list.filter(({ id }) => !ids.includes(id))),
  });

  /** What was taken on this day in earlier years. It is read from the timeline, so it holds exactly what is shown there. */
  const showMemories = async (page, source) => {
    const now = new Date();
    const [year, month, day] = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0'));
    const months = (await source.months()).filter(({ name }) => name.slice(5, 7) === month && name.slice(0, 4) < year);
    const lane = h('section', { class: 'memories', 'aria-label': 'Memories' });
    for (const { name } of months) {
      const list = (await source.load(name)).filter((photo) => getDay(photo).slice(8, 10) === day);
      if (list.length > 0) {
        const years = Number(year) - Number(name.slice(0, 4));
        const cover = list.find(({ isFavorite }) => isFavorite) ?? list.find(({ isVideo }) => !isVideo) ?? list[0];
        lane.append(
          h(
            'button',
            { type: 'button', onclick: () => attempt(() => window.Sandook.openViewer(list[0], makeList(list)), 'The memory could not be opened.') },
            h('img', { src: `${photos}/assets/${cover.id}/thumbnail?size=preview`, alt: '' }),
            h('span', {}, years === 1 ? '1 year ago' : `${years} years ago`),
          ),
        );
      }
    }
    if (lane.children.length > 0) {
      page.prepend(lane);
    }
  };
  const timeline = async (page) => {
    const source = fromTimeline({ withPartners: true, visibility: 'timeline' });
    const close = await showPhotos(page, source, {
      empty: 'No photos yet. Put photos in any folder under Files, or turn on auto upload in the Nextcloud app on your phone. They show up here by themselves.',
    });
    void showMemories(page, source).catch((error) => console.error(error));
    return close;
  };

  const favourites = async (page) => {
    const head = makeHead('Favourites', '');
    page.append(head.element);
    return showPhotos(page, fromTimeline({ isFavorite: true }), { head, empty: 'No favourites yet. Open a photo and choose Favourite.' });
  };

  /** A search by words always finds something, so only what fits best is shown. */
  const MOST_ALIKE = 40;

  /** Immich answers searches one part at a time. */
  const searchAll = async (query, most = 5000) => {
    const found = [];
    for (let next = 1; next && found.length < most; ) {
      const { assets } = await askPhotos('/search/metadata', { method: 'POST', body: { ...query, page: Number(next), size: 1000, withExif: true } });
      found.push(...assets.items);
      next = assets.nextPage;
    }
    return found;
  };

  const videos = async (page) => {
    const head = makeHead('Videos', '');
    page.append(head.element);
    return showPhotos(page, fromList(await searchAll({ type: 'VIDEO' })), { head, empty: 'No videos yet.' });
  };

  const search = async (page, text) => {
    const head = makeHead(`Results for ${text}`, '');
    page.append(head.element);
    const [people, alike, ...lists] = await Promise.all([
      askPhotos(`/search/person?name=${encodeURIComponent(text)}`).catch(() => []),
      askPhotos('/search/smart', { method: 'POST', body: { query: text, size: MOST_ALIKE, withExif: true } }).then(({ assets }) => assets.items, () => []),
      ...['originalFileName', 'description', 'city', 'state', 'country'].map((field) => searchAll({ [field]: text }).catch(() => [])),
    ]);
    const ofPeople = people.length > 0 ? await searchAll({ personIds: [people[0].id] }).catch(() => []) : [];
    head.say(alike.length > 0 ? 'Names, places and people that match, and the photos that look most like it.' : '');
    const found = new Map([...lists.flat(), ...alike, ...ofPeople].map((asset) => [asset.id, asset]));
    return showPhotos(page, fromList([...found.values()]), { head, empty: 'Nothing found. Try the name of a file, a place, a person or a word from a description.' });
  };

  const makeCovers = (items) =>
    h(
      'div',
      { class: 'covers' },
      items.map(({ href, picture, name, about, isRound }) =>
        h('a', { href, class: isRound ? 'round' : '' }, picture ? h('img', { src: picture, alt: '', loading: 'lazy' }) : h('span', { class: 'blank', 'aria-hidden': 'true' }), h('strong', {}, name), about && h('span', {}, about)),
      ),
    );

  const people = async (page) => {
    const head = makeHead('People', '');
    page.append(head.element);
    const { people: list } = await askPhotos('/people?size=500');
    const shown = list.filter(({ isHidden }) => !isHidden);
    head.say(count(shown.length, 'person', 'people'));
    page.append(
      shown.length > 0
        ? makeCovers(shown.map(({ id, name }) => ({ href: `#person-${id}`, picture: `${photos}/people/${id}/thumbnail`, name: name || 'Add a name', isRound: true })))
        : h('p', { class: 'empty' }, 'No people yet. Someone appears here once they are in at least three photos. The admin can turn this on in the Sandook window, under Faces and word search.'),
    );
  };

  const person = async (page, id) => {
    const about = await askPhotos(`/people/${id}`);
    const head = makeHead(
      about.name || 'Someone without a name',
      '',
      h(
        'button',
        {
          type: 'button',
          class: 'plain',
          onclick: () =>
            attempt(async () => {
              const name = await askText('Who is this?', 'Name', about.name ?? '');
              if (name) {
                await askPhotos(`/people/${id}`, { method: 'PUT', body: { name } });
                window.Sandook.reload();
              }
            }, 'The name could not be saved.'),
        },
        'Change name',
      ),
    );
    page.append(head.element);
    return showPhotos(page, fromTimeline({ personId: id }), { head, empty: 'No photos.' });
  };

  const albums = async (page) => {
    const create = () =>
      attempt(async () => {
        const name = await askText('New album', 'Name');
        if (name) {
          const { id } = await askPhotos('/albums', { method: 'POST', body: { albumName: name } });
          window.location.hash = `album-${id}`;
        }
      }, 'The album could not be made.');
    const head = makeHead('Albums', '', h('button', { type: 'button', class: 'main', onclick: create }, 'New album'));
    page.append(head.element);
    const me = await askPhotos('/users/me');
    const all = await askPhotos('/albums');
    const isMine = ({ albumUsers = [], ownerId }) => (ownerId ?? albumUsers.find(({ role }) => role === 'owner')?.user.id) === me.id;
    const toCover = (album, name) => ({ href: `#album-${album.id}`, picture: album.albumThumbnailAssetId && `${photos}/assets/${album.albumThumbnailAssetId}/thumbnail`, name, about: countPhotos(album.assetCount) });
    const mine = all.filter((album) => album.description !== SHARED_ALBUM && isMine(album));
    const shared = all.filter((album) => album.description === SHARED_ALBUM && !isMine(album) && album.assetCount > 0);
    head.say(count(mine.length, 'album'));
    page.append(mine.length > 0 ? makeCovers(mine.map((album) => toCover(album, album.albumName))) : h('p', { class: 'empty' }, 'No albums yet. An album can hold photos from different folders.'));
    if (shared.length > 0) {
      const getOwner = ({ owner, albumUsers = [] }) => (owner ?? albumUsers.find(({ role }) => role === 'owner')?.user)?.name ?? '';
      page.append(h('h2', {}, 'Single photos shared with you'), makeCovers(shared.map((album) => toCover(album, `From ${getOwner(album)}`))));
    }
  };

  const album = async (page, id) => {
    const about = await askPhotos(`/albums/${id}`);
    const isShared = about.description === SHARED_ALBUM;
    const change = (label, action, problem) => h('button', { type: 'button', class: 'plain', onclick: () => attempt(action, problem) }, label);
    const actions = isShared
      ? []
      : [
          change(
            'Rename',
            async () => {
              const name = await askText('Rename the album', 'Name', about.albumName);
              if (name) {
                await askPhotos(`/albums/${id}`, { method: 'PATCH', body: { albumName: name } });
                window.Sandook.reload();
              }
            },
            'The album could not be renamed.',
          ),
          change(
            'Delete album',
            async () => {
              if (await confirm(`Delete the album ${about.albumName}?`, 'The photos stay in their folders.', 'Delete album')) {
                await askPhotos(`/albums/${id}`, { method: 'DELETE' });
                window.location.hash = 'albums';
              }
            },
            'The album could not be deleted.',
          ),
        ];
    const head = makeHead(isShared ? 'Single photos shared with you' : about.albumName, '', actions);
    page.append(head.element);
    return showPhotos(page, fromTimeline({ albumId: id }), { head, albumId: isShared ? undefined : id, empty: 'This album is empty. Select photos in the timeline and choose Add to album.' });
  };

  const folders = async (page) => {
    page.append(makeHead('Folders in your timeline', 'Tick the folders whose photos you want to see in the timeline and on the map. This only changes it for you.').element);
    const { folders: list } = await ask(own('/folders'));
    if (list.length === 0) {
      page.append(h('p', { class: 'empty' }, 'No folders with photos yet.'));
      return;
    }
    const groups = [
      ['Your folders', list.filter(({ from }) => from === null)],
      ['Shared with you', list.filter(({ from }) => from !== null && from !== 'connected')],
      ['Connected folders on the PC', list.filter(({ from }) => from === 'connected')],
    ];
    for (const [title, some] of groups.filter(([, items]) => items.length > 0)) {
      page.append(
        h('h2', {}, title),
        h(
          'ul',
          { class: 'folders' },
          some
            .toSorted((a, b) => a.name.localeCompare(b.name))
            .map((folder) => {
              const tick = h('input', { type: 'checkbox', checked: folder.isShown });
              tick.addEventListener('change', async () => {
                const isSaved = await attempt(() => ask(own(`/folders/${folder.fileId}/timeline`), { method: 'PUT', body: { isShown: tick.checked } }).then(() => true), 'The choice could not be saved.');
                if (!isSaved) {
                  tick.checked = !tick.checked;
                }
              });
              return h('li', {}, h('label', {}, tick, h('span', {}, h('strong', {}, folder.name), h('small', {}, `${countPhotos(folder.photos)}${folder.from && folder.from !== 'connected' ? `, from ${folder.from}` : ''}`))), h('a', { href: OC.generateUrl('/apps/files/files/{id}?dir={folder}', { id: folder.fileId, folder: `/${folder.name}` }) }, 'Open in Files'));
            }),
        ),
      );
    }
  };

  const map = async (page) => {
    page.append(makeHead('Map', 'Choose a circle to see the photos taken there.').element);
    return window.Sandook.showMap(page, { openPhoto });
  };

  Object.assign(window.Sandook, { makeHead, pages: { timeline, people, person, albums, album, map, favourites, videos, folders, search } });
})();
