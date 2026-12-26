// SPDX-License-Identifier: AGPL-3.0-or-later
// Photos by day, one month at a time, with a bar of years to jump through.
(() => {
  'use strict';

  const { h, fill, icon, photos, askPhotos, count, attempt, deletePhotos, addToAlbum, findFiles } = window.Sandook;
  const ROW = 180;

  const getDay = (photo) => new Date(new Date(photo.takenAt).valueOf() + (photo.offsetHours ?? 0) * 3_600_000).toISOString().slice(0, 10);
  const formatDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const formatMonth = (month) => new Date(`${month.slice(0, 7)}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const formatDuration = (ms) => {
    const seconds = Math.round(ms / 1000);
    const parts = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
    return (parts[0] > 0 ? parts : parts.slice(1)).map((part, index) => (index === 0 ? String(part) : String(part).padStart(2, '0'))).join(':');
  };

  /** Immich sends one list for each property of the photos in a month. */
  const readMonth = (month) =>
    month.id.map((id, index) => ({
      id,
      ratio: month.ratio[index] || 1,
      isFavorite: month.isFavorite[index],
      isVideo: !month.isImage[index],
      duration: month.duration[index],
      takenAt: month.fileCreatedAt[index].replace(' ', 'T').replace(/(\.\d+)?(Z|\+00(:00)?)?$/, 'Z'),
      offsetHours: month.localOffsetHours[index],
      city: month.city?.[index],
    }));

  const readAsset = (asset) => ({
    id: asset.id,
    ratio: asset.width && asset.height ? asset.width / asset.height : 1,
    isFavorite: asset.isFavorite,
    isVideo: asset.type === 'VIDEO',
    duration: asset.duration,
    takenAt: asset.localDateTime,
    offsetHours: 0,
    city: asset.exifInfo?.city,
  });

  /**
   * Shows photos. `source.months` gives each month with its number of photos, `source.load` the photos of one month.
   */
  class Grid {
    #scroller;
    #months = [];
    #observer;
    #picked = new Set();
    #bar;
    #onOpen;
    #onChange;
    #albumId;
    #years;
    #position;

    constructor({ scroller, onOpen, onChange, albumId }) {
      this.#scroller = scroller;
      this.#onOpen = onOpen;
      this.#onChange = onChange;
      this.#albumId = albumId;
      this.element = h('div', { class: 'grid' });
    }

    async show(source) {
      const months = await source.months();
      this.total = months.reduce((sum, month) => sum + month.count, 0);
      const list = h('div', { class: 'months' });
      this.#observer = new IntersectionObserver((entries) => entries.forEach((entry) => this.#onNear(entry)), { root: this.#scroller, rootMargin: '1200px 0px' });
      this.#months = months.map(({ name, count: number }) => {
        const element = h('section', { class: 'month', 'aria-label': formatMonth(name) });
        // A first guess, so the bar of years is about right before the photos are there.
        element.style.minHeight = `${Math.ceil(number / 5) * (ROW + 40)}px`;
        const month = { name, number, element, load: () => source.load(name), isNear: false };
        list.append(element);
        this.#observer.observe(element);
        return month;
      });
      this.#bar = h('div', { class: 'picked', hidden: true });
      this.element.replaceChildren(this.#bar, list, ...(months.length > 1 ? [this.#makeYears()] : []));
      return this;
    }

    close() {
      this.#observer?.disconnect();
      this.#scroller.removeEventListener('scroll', this.#position);
    }

    /** All photos that are loaded, in the order they are shown. */
    get photos() {
      return this.#months.flatMap((month) => month.photos ?? []);
    }

    /** The photo before or after another one, also when it is in a month that isn't loaded yet. */
    async getNext(id, step) {
      const index = this.#months.findIndex((month) => month.photos?.some((photo) => photo.id === id));
      if (index === -1) {
        return undefined;
      }
      const position = this.#months[index].photos.findIndex((photo) => photo.id === id) + step;
      if (this.#months[index].photos[position]) {
        return this.#months[index].photos[position];
      }
      for (let other = index + step; this.#months[other]; other += step) {
        const list = await this.#load(this.#months[other]);
        if (list.length > 0) {
          return step > 0 ? list[0] : list.at(-1);
        }
      }
      return undefined;
    }

    update(id, changes) {
      for (const month of this.#months) {
        const photo = month.photos?.find((other) => other.id === id);
        if (photo) {
          Object.assign(photo, changes);
          this.#draw(month);
        }
      }
    }

    remove(ids) {
      for (const month of this.#months) {
        if (month.photos?.some(({ id }) => ids.includes(id))) {
          const left = month.photos.filter(({ id }) => !ids.includes(id));
          this.total -= month.photos.length - left.length;
          month.photos = left;
          this.#draw(month);
        }
      }
      this.#pick(ids, false);
      this.#onChange?.();
    }

    #load(month) {
      month.loading ??= month.load().then(
        (list) => {
          month.photos = list;
          return list;
        },
        (error) => {
          month.loading = undefined;
          throw error;
        },
      );
      return month.loading;
    }

    #onNear({ target, isIntersecting }) {
      const month = this.#months.find(({ element }) => element === target);
      month.isNear = isIntersecting;
      if (!isIntersecting) {
        // Far away months keep their height but not their pictures, so a large library stays quick.
        if (month.isDrawn) {
          target.style.minHeight = `${target.offsetHeight}px`;
          target.replaceChildren();
          month.isDrawn = false;
        }
        return;
      }
      void this.#load(month).then(
        () => month.isNear && this.#draw(month),
        (error) => {
          console.error(error);
          target.replaceChildren(h('p', { class: 'problem' }, 'These photos could not be loaded. ', h('button', { type: 'button', class: 'plain', onclick: () => this.#onNear({ target, isIntersecting: true }) }, 'Try again')));
        },
      );
    }

    #draw(month) {
      const days = Map.groupBy(month.photos, getDay);
      month.isDrawn = true;
      month.element.replaceChildren(...[...days].map(([day, list]) => this.#makeDay(day, list)), h('span', { class: 'rest', 'aria-hidden': 'true' }));
      month.element.style.minHeight = '';
    }

    #makeDay(day, list) {
      const width = list.reduce((sum, { ratio }) => sum + ratio, 0);
      const isPicked = list.every(({ id }) => this.#picked.has(id));
      const places = [...new Set(list.map(({ city }) => city).filter(Boolean))].slice(0, 2).join(' and ');
      const pick = h('button', { type: 'button', class: 'pick', 'aria-pressed': String(isPicked), 'aria-label': `Select all from ${formatDay(day)}`, onclick: () => this.#pick(list.map(({ id }) => id), !isPicked) }, icon('check', 16));
      return h(
        'section',
        { class: 'day', style: { flex: `${width} 1 ${Math.round(width * ROW * 0.72)}px` } },
        h('h2', {}, pick, h('span', {}, formatDay(day), places && h('small', {}, ` ${places}`))),
        h('div', { class: 'row' }, list.map((photo) => this.#makePhoto(photo))),
      );
    }

    #makePhoto(photo) {
      const isPicked = this.#picked.has(photo.id);
      const about = `${photo.isVideo ? 'Video' : 'Photo'} from ${formatDay(getDay(photo))}${photo.city ? `, ${photo.city}` : ''}`;
      const open = h(
        'button',
        {
          type: 'button',
          class: 'open',
          'aria-label': about,
          onclick: (event) => (this.#picked.size > 0 || event.ctrlKey || event.metaKey ? this.#pick([photo.id], !this.#picked.has(photo.id)) : this.#onOpen(photo, this)),
        },
        h('img', { src: `${photos}/assets/${photo.id}/thumbnail`, alt: '', loading: 'lazy', decoding: 'async', onerror: (event) => event.target.closest('.photo').classList.add('waiting') }),
      );
      return h(
        'div',
        { class: `photo${isPicked ? ' chosen' : ''}`, 'data-id': photo.id, style: { flex: `${photo.ratio} 1 ${Math.round(photo.ratio * ROW * 0.6)}px` } },
        open,
        h('button', { type: 'button', class: 'pick', 'aria-pressed': String(isPicked), 'aria-label': `Select ${about}`, onclick: () => this.#pick([photo.id], !this.#picked.has(photo.id)) }, icon('check', 16)),
        photo.isVideo && h('span', { class: 'length' }, photo.duration ? formatDuration(photo.duration) : '', icon('play', 12)),
        photo.isFavorite && h('span', { class: 'liked', role: 'img', 'aria-label': 'Favourite' }, icon('heart', 18)),
      );
    }

    #pick(ids, isPicked) {
      for (const id of ids) {
        if (isPicked) {
          this.#picked.add(id);
        } else {
          this.#picked.delete(id);
        }
      }
      for (const element of this.element.querySelectorAll('.photo')) {
        const isChosen = this.#picked.has(element.dataset.id);
        element.classList.toggle('chosen', isChosen);
        element.querySelector('.pick').setAttribute('aria-pressed', String(isChosen));
      }
      for (const day of this.element.querySelectorAll('.day')) {
        const all = [...day.querySelectorAll('.photo')];
        const pick = day.querySelector('h2 .pick');
        const isWhole = all.every((element) => this.#picked.has(element.dataset.id));
        pick.setAttribute('aria-pressed', String(isWhole));
        pick.onclick = null;
        const fresh = pick.cloneNode(true);
        fresh.addEventListener('click', () => this.#pick(all.map((element) => element.dataset.id), !isWhole));
        pick.replaceWith(fresh);
      }
      this.element.classList.toggle('picking', this.#picked.size > 0);
      this.#drawBar();
    }

    #drawBar() {
      const ids = [...this.#picked];
      this.#bar.hidden = ids.length === 0;
      const done = () => this.#pick(ids, false);
      const mine = this.photos.filter(({ id }) => this.#picked.has(id));
      const isLiked = mine.length > 0 && mine.every(({ isFavorite }) => isFavorite);
      const button = (label, action, problem) => h('button', { type: 'button', onclick: () => attempt(action, problem) }, label);
      fill(
        this.#bar,
        h('strong', {}, `${ids.length.toLocaleString()} selected`),
        button('Add to album', async () => (await addToAlbum(ids)) && done(), 'The photos could not be added to the album.'),
        this.#albumId &&
          button(
            'Remove from album',
            async () => {
              await askPhotos(`/albums/${this.#albumId}/assets`, { method: 'DELETE', body: { ids } });
              this.remove(ids);
            },
            'The photos could not be removed from the album.',
          ),
        button(
          isLiked ? 'Remove from favourites' : 'Favourite',
          async () => {
            await askPhotos('/assets', { method: 'PUT', body: { ids, isFavorite: !isLiked } });
            ids.forEach((id) => this.update(id, { isFavorite: !isLiked }));
            done();
          },
          'Only your own photos can be favourites.',
        ),
        ids.length === 1 && button('Share', () => window.Sandook.openShare(ids[0]), 'This photo can’t be shared.'),
        button('Delete', async () => this.remove(await deletePhotos(ids)), 'The photos could not be deleted.'),
        h('button', { type: 'button', class: 'end', onclick: done }, 'Cancel'),
      );
      this.#bar.querySelectorAll('button').forEach((element) => element.classList.add('plain'));
    }

    #makeYears() {
      const label = h('span', { class: 'label', hidden: true });
      const line = h('span', { class: 'line' });
      this.#years = h('div', { class: 'years', role: 'slider', tabindex: 0, 'aria-label': 'Jump to a date', 'aria-valuemin': 0, 'aria-valuemax': this.#months.length - 1, 'aria-valuenow': 0 }, line, label);
      const total = this.#months.reduce((sum, month) => sum + month.number, 0);
      let passed = 0;
      let lastYear;
      let lastAt = -1;
      let lastDot = -1;
      this.#months.forEach((month) => {
        month.from = passed / total;
        passed += month.number;
        month.to = passed / total;
        const year = month.name.slice(0, 4);
        if (year !== lastYear && month.from - lastAt > 0.035) {
          this.#years.append(h('span', { class: 'year', style: { top: `${month.from * 100}%` } }, year));
          lastAt = month.from;
        } else if (month.from - lastDot > 0.014) {
          this.#years.append(h('span', { class: 'dot', style: { top: `${month.from * 100}%` } }));
          lastDot = month.from;
        }
        lastYear = year;
      });

      const jump = (index, part = 0) => {
        const { element } = this.#months[index];
        this.#scroller.scrollTop += element.getBoundingClientRect().top - this.#scroller.getBoundingClientRect().top + element.offsetHeight * part - 8;
      };
      const find = (event) => {
        const box = this.#years.getBoundingClientRect();
        const at = Math.min(0.9999, Math.max(0, (event.clientY - box.top) / box.height));
        const index = Math.max(0, this.#months.findIndex(({ to }) => at < to));
        const { from, to } = this.#months[index];
        return { at, index, part: (at - from) / (to - from) };
      };
      const showLabel = (event) => {
        const { at, index } = find(event);
        label.textContent = formatMonth(this.#months[index].name);
        label.style.top = `${at * 100}%`;
        label.hidden = false;
      };
      this.#years.addEventListener('pointerdown', (event) => {
        this.#years.setPointerCapture(event.pointerId);
        const { index, part } = find(event);
        jump(index, part);
      });
      this.#years.addEventListener('pointermove', (event) => {
        showLabel(event);
        if (this.#years.hasPointerCapture(event.pointerId)) {
          const { index, part } = find(event);
          jump(index, part);
        }
      });
      this.#years.addEventListener('pointerleave', () => (label.hidden = true));
      this.#years.addEventListener('keydown', (event) => {
        const steps = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 };
        if (steps[event.key]) {
          event.preventDefault();
          jump(Math.min(this.#months.length - 1, Math.max(0, Number(this.#years.getAttribute('aria-valuenow')) + steps[event.key])));
        }
      });
      let isPlanned = false;
      this.#position = () => {
        if (isPlanned) {
          return;
        }
        isPlanned = true;
        requestAnimationFrame(() => {
          isPlanned = false;
          const top = this.#scroller.getBoundingClientRect().top;
          const index = Math.max(0, this.#months.findLastIndex(({ element }) => element.getBoundingClientRect().top <= top + 12));
          const box = this.#months[index].element.getBoundingClientRect();
          const { from, to, name } = this.#months[index];
          line.style.top = `${(from + (to - from) * Math.min(1, Math.max(0, (top - box.top) / box.height))) * 100}%`;
          this.#years.setAttribute('aria-valuenow', index);
          this.#years.setAttribute('aria-valuetext', formatMonth(name));
        });
      };
      this.#scroller.addEventListener('scroll', this.#position, { passive: true });
      return this.#years;
    }
  }

  /** Photos straight from Immich's timeline, such as everything, an album or a person. */
  const fromTimeline = (query) => {
    const search = new URLSearchParams(query);
    return {
      months: async () => (await askPhotos(`/timeline/buckets?${search}`)).map(({ timeBucket, count: number }) => ({ name: timeBucket, count: number })),
      load: async (name) => readMonth(await askPhotos(`/timeline/bucket?${new URLSearchParams({ ...query, timeBucket: name })}`)),
    };
  };

  /** Photos that are already known, such as the results of a search. */
  const fromList = (assets) => {
    const months = Map.groupBy(
      assets.map(readAsset).toSorted((a, b) => (a.takenAt < b.takenAt ? 1 : -1)),
      ({ takenAt }) => takenAt.slice(0, 7),
    );
    return { months: async () => [...months].map(([name, list]) => ({ name, count: list.length })), load: async (name) => months.get(name) };
  };

  Object.assign(window.Sandook, {
    Grid,
    getDay,
    fromTimeline,
    fromList,
    formatDay,
    openShare: async (id) => {
      const { [id]: file } = await findFiles([id]);
      if (!file?.canShare) {
        throw new Error('not shareable');
      }
      const folder = file.path.slice(0, file.path.lastIndexOf('/')) || '/';
      window.location.assign(OC.generateUrl('/apps/files/files/{id}?dir={folder}&opendetails=true', { id: file.fileId, folder }));
    },
    countPhotos: (number) => count(number, 'photo or video', 'photos and videos'),
  });
})();
