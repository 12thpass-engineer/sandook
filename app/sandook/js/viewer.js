// SPDX-License-Identifier: AGPL-3.0-or-later
// One photo or video on the whole screen, with what is known about it.
(() => {
  'use strict';

  const { h, fill, photos, askPhotos, attempt, addToAlbum, deletePhotos, findFiles } = window.Sandook;

  const formatSize = (bytes) => {
    const units = ['B', 'KB', 'MB', 'GB'];
    const step = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
    return `${(bytes / 1024 ** step).toLocaleString(undefined, { maximumFractionDigits: step > 1 ? 1 : 0 })} ${units[step]}`;
  };

  const open = async (first, grid) => {
    const before = document.activeElement;
    const stage = h('div', { class: 'stage' });
    const about = h('aside', { class: 'about' });
    const dialog = h('dialog', { class: 'sandook-viewer', 'aria-label': 'Photo' });
    let photo = first;
    let turn = 0;

    // Nextcloud's own page takes some keys for itself, so these are read before it does.
    const onKey = (event) => {
      if (document.querySelector('.sandook-dialog')) {
        return;
      }
      const isWriting = ['TEXTAREA', 'VIDEO', 'INPUT'].includes(event.target.tagName);
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (event.key === 'Escape' || (step && !isWriting)) {
        event.preventDefault();
        event.stopPropagation();
        if (step) {
          void go(step);
        } else {
          close();
        }
      }
    };
    const close = () => {
      window.removeEventListener('keydown', onKey, true);
      dialog.querySelector('video')?.pause();
      dialog.close();
      dialog.remove();
      before?.focus?.();
    };
    const go = (step) =>
      attempt(async () => {
        const next = await grid.getNext(photo.id, step);
        if (next) {
          photo = next;
          await show();
        }
      }, 'The next photo could not be opened.');

    const like = () =>
      attempt(async () => {
        await askPhotos(`/assets/${photo.id}`, { method: 'PUT', body: { isFavorite: !photo.isFavorite } });
        photo.isFavorite = !photo.isFavorite;
        grid.update(photo.id, { isFavorite: photo.isFavorite });
        await show({ isSamePhoto: true });
      }, 'Only your own photos can be favourites.');

    const remove = async () => {
      const next = (await grid.getNext(photo.id, 1)) ?? (await grid.getNext(photo.id, -1));
      const deleted = await deletePhotos([photo.id]);
      if (deleted.length === 0) {
        return;
      }
      grid.remove(deleted);
      if (next) {
        photo = next;
        await show();
      } else {
        close();
      }
    };

    const describe = async (mine) => {
      const [asset, files] = await Promise.all([askPhotos(`/assets/${photo.id}`), findFiles([photo.id]).catch(() => ({}))]);
      if (mine !== turn) {
        return;
      }
      const { exifInfo: details = {}, people = [] } = asset;
      const file = files[photo.id];
      const taken = new Date(asset.localDateTime.replace(/Z$/, ''));
      const folder = file && (file.path.slice(0, file.path.lastIndexOf('/')) || '/');
      const place = [details.city, details.state, details.country].filter(Boolean).join(', ');
      const camera = [details.make, details.model].filter(Boolean).join(' ');
      const lens = [details.fNumber && `f/${details.fNumber}`, details.exposureTime && `${details.exposureTime} s`, details.focalLength && `${details.focalLength} mm`, details.iso && `ISO ${details.iso}`].filter(Boolean).join(', ');
      const text = h('textarea', { rows: 2, placeholder: 'Add a description', 'aria-label': 'Description', value: details.description ?? '' });
      text.addEventListener('change', () => attempt(() => askPhotos(`/assets/${asset.id}`, { method: 'PUT', body: { description: text.value } }), 'Only your own photos can have a description from you.'));
      const row = (label, ...content) => h('div', { class: 'row' }, h('span', {}, label), h('div', {}, ...content));
      fill(
        about,
        h('h2', {}, taken.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })),
        h('p', {}, taken.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })),
        text,
        folder && row('Folder', h('a', { href: OC.generateUrl('/apps/files/files/{id}?dir={folder}&openfile=false', { id: file.fileId, folder }) }, folder === '/' ? 'All files' : folder.slice(1))),
        place && row('Place', place),
        people.length > 0 && row('People', people.map(({ id, name }) => h('a', { href: `#person-${id}`, onclick: close }, name || 'Someone without a name'))),
        row('File', asset.originalFileName, h('br'), [details.fileSizeInByte && formatSize(details.fileSizeInByte), asset.width && `${asset.width} × ${asset.height}`].filter(Boolean).join(', ')),
        camera && row('Camera', camera, lens && h('br'), lens),
      );
    };

    const show = async ({ isSamePhoto = false } = {}) => {
      const mine = ++turn;
      if (!isSamePhoto) {
        const picture = photo.isVideo
          ? h('video', { src: `${photos}/assets/${photo.id}/video/playback`, poster: `${photos}/assets/${photo.id}/thumbnail?size=preview`, controls: true, autoplay: true, playsinline: true })
          : h('img', { src: `${photos}/assets/${photo.id}/thumbnail?size=preview`, alt: '' });
        picture.addEventListener('error', () => mine === turn && stage.replaceChildren(h('p', { class: 'problem' }, photo.isVideo ? 'This video isn’t ready to play yet. Try again in a few minutes.' : 'This photo could not be shown.')));
        stage.replaceChildren(picture);
        about.replaceChildren();
      }
      dialog.querySelector('.like').textContent = photo.isFavorite ? 'Remove from favourites' : 'Favourite';
      dialog.querySelector('.download').href = `${photos}/assets/${photo.id}/original`;
      await describe(mine).catch((error) => console.error(error));
    };

    const button = (label, action, className = '') => h('button', { type: 'button', class: `plain ${className}`, onclick: action }, label);
    dialog.append(
      h(
        'div',
        { class: 'bar' },
        button('Close', close),
        h('span', { class: 'gap' }),
        button('Previous', () => go(-1)),
        button('Next', () => go(1)),
        h('span', { class: 'gap' }),
        button('Favourite', like, 'like'),
        button('Add to album', () => attempt(() => addToAlbum([photo.id]), 'The photo could not be added to the album.')),
        button('Share', () => attempt(() => window.Sandook.openShare(photo.id), 'This photo can’t be shared by you.')),
        h('a', { class: 'plain download', download: '' }, 'Download'),
        button('Delete', () => attempt(remove, 'The photo could not be deleted.')),
      ),
      stage,
      about,
    );
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });
    window.addEventListener('keydown', onKey, true);
    document.body.append(dialog);
    dialog.showModal();
    await show();
  };

  window.Sandook.openViewer = open;
})();
