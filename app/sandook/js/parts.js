// SPDX-License-Identifier: AGPL-3.0-or-later
// What every page uses: asking for data, making elements, messages and dialogs.
(() => {
  'use strict';

  const own = (route) => OC.generateUrl(`/apps/sandook${route}`);
  const photos = `${OC.getRootPath()}/photos-api`;

  /** Makes an element. Text always goes in as text, so nothing in a file name can become part of the page. */
  const h = (tag, properties = {}, ...children) => {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(properties)) {
      if (value === undefined || value === null || value === false) {
        continue;
      }
      if (name.startsWith('on')) {
        element.addEventListener(name.slice(2), value);
      } else if (name === 'style') {
        Object.assign(element.style, value);
      } else if (['checked', 'value', 'disabled', 'selected', 'muted'].includes(name)) {
        element[name] = value;
      } else {
        element.setAttribute(name, value === true ? '' : value);
      }
    }
    return fill(element, ...children);
  };

  /** Replaces what is in an element. Parts that are left out must not turn into text. */
  const fill = (element, ...children) => {
    element.replaceChildren(...children.flat(Infinity).filter((child) => child !== undefined && child !== null && child !== false && child !== ''));
    return element;
  };

  const ICONS = {
    timeline: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
    people: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM1 20c0-4 3-7 8-7s8 3 8 7zM17 11a3 3 0 1 0-2-5M19 20h4c0-3-2-6-6-6',
    albums: 'M6 3h15v13H6zM3 7v13h15v-2H5V7z',
    map: 'M12 22s7-7 7-13a7 7 0 1 0-14 0c0 6 7 13 7 13zm0-10a3 3 0 1 1 0-6 3 3 0 0 1 0 6z',
    heart: 'M12 21l-8-8a5 5 0 0 1 8-6 5 5 0 0 1 8 6z',
    video: 'M3 5h13v14H3zM17 10l5-4v12l-5-4z',
    folder: 'M2 5q0-2 2-2h5l3 3h8q2 0 2 2v10q0 2-2 2H4q-2 0-2-2z',
    tasks: 'M4 6h10v3H4zM4 11h16v3H4zM4 16h7v3H4z',
    film: 'M3 4h18v16H3zM5 6v2h2V6zM5 11v2h2v-2zM5 16v2h2v-2zM17 6v2h2V6zM17 11v2h2v-2zM17 16v2h2v-2zM9 6v12h6V6z',
    picture: 'M3 4h18v16H3zM5 18h14l-5-7-3 4-2-2z',
    moon: 'M20 14A8 8 0 1 1 10 4a7 7 0 0 0 10 10z',
    file: 'M5 2h9l5 5v15H5zM13 3v5h5zM8 12v2h8v-2zM8 16v2h8v-2z',
    play: 'M7 4l13 8-13 8z',
    check: 'M5 12l5 5 9-10',
  };
  const icon = (name, size = 20) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('icon', `icon-${name}`);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[name]);
    path.setAttribute('fill-rule', 'evenodd');
    svg.append(path);
    return svg;
  };

  class Refused extends Error {}

  const ask = async (address, { method = 'GET', body } = {}) => {
    const response = await fetch(address, {
      method,
      headers: { requesttoken: OC.requestToken, accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      throw Object.assign(new Refused(`${method} ${address}: ${response.status}`), { status: response.status });
    }
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };

  let session;
  const openSession = () => {
    session = ask(own('/session'), { method: 'POST' }).catch((error) => {
      session = undefined;
      throw error;
    });
    return session;
  };

  /** Asks the photo side. Its sign-in is renewed by itself for as long as someone is signed in to Nextcloud. */
  const askPhotos = async (route, options) => {
    await (session ?? openSession());
    try {
      return await ask(photos + route, options);
    } catch (error) {
      if (error.status !== 401) {
        throw error;
      }
      await openSession();
      return ask(photos + route, options);
    }
  };

  const count = (number, one, many = `${one}s`) => `${number.toLocaleString()} ${number === 1 ? one : many}`;

  const say = (text) => {
    const line = h('div', { class: 'sandook-message', role: 'status' }, text);
    document.body.append(line);
    setTimeout(() => line.remove(), 5000);
  };

  /** Runs an action, and says in plain words when it didn't work. */
  const attempt = async (action, problem) => {
    try {
      return await action();
    } catch (error) {
      console.error(error);
      say(problem);
      return undefined;
    }
  };

  const openDialog = (title, content, buttons) =>
    new Promise((resolve) => {
      const dialog = h('dialog', { class: 'sandook-dialog', 'aria-label': title });
      // Nextcloud's own page takes some keys for itself, so this is read before it does.
      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(undefined);
        }
      };
      window.addEventListener('keydown', onKey, true);
      const close = (value) => {
        window.removeEventListener('keydown', onKey, true);
        dialog.close();
        dialog.remove();
        resolve(value);
      };
      const form = h(
        'form',
        {
          onsubmit: (event) => {
            event.preventDefault();
            const { value } = event.submitter ?? {};
            const button = buttons.find(({ id }) => id === value) ?? buttons.at(-1);
            close(button.getValue ? button.getValue() : button.id);
          },
        },
        h('h2', {}, title),
        content,
        h('div', { class: 'buttons' }, buttons.map(({ id, label, isMain }) => h('button', { type: 'submit', value: id, class: isMain ? 'main' : 'plain', formnovalidate: !isMain }, label))),
      );
      dialog.append(form);
      dialog.addEventListener('cancel', () => close(undefined));
      document.body.append(dialog);
      dialog.showModal();
    });

  const confirm = async (title, text, label) =>
    (await openDialog(title, h('p', {}, text), [
      { id: 'no', label: 'Cancel' },
      { id: 'yes', label, isMain: true },
    ])) === 'yes';

  const askText = async (title, label, value = '') => {
    const field = h('input', { type: 'text', value, required: true, maxlength: 200 });
    const answer = await openDialog(title, h('label', {}, label, field), [
      { id: 'no', label: 'Cancel', getValue: () => undefined },
      { id: 'yes', label: 'Save', isMain: true, getValue: () => field.value.trim() },
    ]);
    return answer || undefined;
  };

  /** Where photos are among the person's own files. */
  const findFiles = async (ids) => (await ask(own('/files'), { method: 'POST', body: { assetIds: ids } })).files;

  const deleteFile = async (path) => {
    const user = encodeURIComponent(document.head.dataset.user);
    const response = await fetch(`${OC.getRootPath()}/remote.php/dav/files/${user}${path.split('/').map((part) => encodeURIComponent(part)).join('/')}`, { method: 'DELETE', headers: { requesttoken: OC.requestToken } });
    if (!response.ok) {
      throw new Refused(`deleting: ${response.status}`);
    }
  };

  /** Deleting is done in Nextcloud, so photos go to its deleted files and can come back. */
  const deletePhotos = async (ids) => {
    const files = await findFiles(ids);
    const allowed = ids.filter((id) => files[id]?.canDelete);
    if (allowed.length === 0) {
      say(ids.length === 1 ? 'You can’t delete this photo. It is in a read-only folder or belongs to someone else.' : 'You can’t delete these photos. They are in read-only folders or belong to someone else.');
      return [];
    }
    const left = ids.length - allowed.length;
    const text = `You can get ${allowed.length === 1 ? 'it' : 'them'} back from Deleted files.${left > 0 ? ` ${count(left, 'photo')} can’t be deleted by you and will stay.` : ''}`;
    if (!(await confirm(`Delete ${count(allowed.length, 'photo')}?`, text, 'Delete'))) {
      return [];
    }
    const deleted = [];
    for (const id of allowed) {
      if ((await attempt(() => deleteFile(files[id].path).then(() => true), 'A photo could not be deleted.')) === true) {
        deleted.push(id);
      }
    }
    return deleted;
  };

  const addToAlbum = async (ids) => {
    const albums = (await askPhotos('/albums')).filter(({ description }) => description !== 'sandook:shared');
    const choice = h('select', {}, albums.map(({ id, albumName }) => h('option', { value: id }, albumName)), h('option', { value: '' }, 'New album'));
    const name = h('input', { type: 'text', maxlength: 200, placeholder: 'Name of the new album' });
    const update = () => {
      name.hidden = choice.value !== '';
      name.required = choice.value === '';
    };
    choice.addEventListener('change', update);
    update();
    const answer = await openDialog(`Add ${count(ids.length, 'photo')} to an album`, h('div', { class: 'fields' }, h('label', {}, 'Album', choice), name), [
      { id: 'no', label: 'Cancel', getValue: () => undefined },
      { id: 'yes', label: 'Add', isMain: true, getValue: () => ({ id: choice.value, name: name.value.trim() }) },
    ]);
    if (!answer) {
      return false;
    }
    if (answer.id) {
      await askPhotos(`/albums/${answer.id}/assets`, { method: 'PUT', body: { ids } });
    } else {
      await askPhotos('/albums', { method: 'POST', body: { albumName: answer.name, assetIds: ids } });
    }
    say('Added to the album.');
    return true;
  };

  window.Sandook = { h, fill, icon, own, photos, ask, askPhotos, count, say, attempt, openDialog, confirm, askText, findFiles, deletePhotos, addToAlbum };
})();
