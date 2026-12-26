// SPDX-License-Identifier: AGPL-3.0-or-later
// A map drawn from a file on this PC, so the places of photos are never sent to a map website.
(() => {
  'use strict';

  const { h, fill, askPhotos, Grid, fromList, countPhotos } = window.Sandook;
  const WORLD = 360;
  const NEAREST = 40_000;

  // The usual flat projection of web maps, in degrees of longitude.
  const toX = (longitude) => longitude + 180;
  const toY = (latitude) => {
    const angle = (Math.min(84, Math.max(-84, latitude)) * Math.PI) / 180;
    return 180 - (Math.log(Math.tan(Math.PI / 4 + angle / 2)) * 180) / Math.PI;
  };

  let world;
  /** Every border on the flat map, with the box it fits in. */
  const getWorld = async () => {
    world ??= fetch(OC.filePath('sandook', 'img', 'world.json'))
      .then((response) => response.json())
      .then((lines) =>
        lines.map((line) => {
          const points = [];
          const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
          for (let index = 0; index < line.length; index += 2) {
            const [x, y] = [toX(line[index]), toY(line[index + 1])];
            points.push(x, y);
            box.left = Math.min(box.left, x);
            box.right = Math.max(box.right, x);
            box.top = Math.min(box.top, y);
            box.bottom = Math.max(box.bottom, y);
          }
          return { points, box };
        }),
      );
    return world;
  };

  /** Cuts off what lies far outside the picture. Drawing it would cost a lot of memory when zoomed in. */
  const cut = (points, limits) => {
    let list = points;
    for (const [axis, limit, sign] of limits) {
      const result = [];
      for (let index = 0; index < list.length; index += 2) {
        const before = (index + list.length - 2) % list.length;
        const isInside = (list[index + axis] - limit) * sign >= 0;
        if (isInside !== (list[before + axis] - limit) * sign >= 0) {
          const part = (limit - list[before + axis]) / (list[index + axis] - list[before + axis]);
          result.push(list[before] + (list[index] - list[before]) * part, list[before + 1] + (list[index + 1] - list[before + 1]) * part);
        }
        if (isInside) {
          result.push(list[index], list[index + 1]);
        }
      }
      list = result;
    }
    return list;
  };

  const show = async (page, { openPhoto }) => {
    const [markers, land] = await Promise.all([askPhotos('/map/markers?withPartners=true'), getWorld()]);
    if (markers.length === 0) {
      page.append(h('p', { class: 'empty' }, 'No photos with a place yet. Phones add the place when location is on for the camera.'));
      return undefined;
    }
    const points = markers.map(({ id, lat, lon, city }) => ({ id, x: toX(lon), y: toY(lat), city }));
    const canvas = h('canvas', { tabindex: 0, 'aria-label': `Map with ${countPhotos(points.length)}. Use the arrow keys to move and plus and minus to zoom.` });
    const buttons = h('div', { class: 'zoom' });
    const list = h('div', { class: 'found' });
    const box = h('div', { class: 'map' }, canvas, buttons);
    page.append(h('div', { class: 'map-page' }, box, list));
    const context = canvas.getContext('2d');
    let view = { x: WORLD / 2, y: WORLD / 2, scale: 2 };
    let groups = [];
    let chosen;
    let grid;

    const colour = (name) => getComputedStyle(page).getPropertyValue(name).trim();

    /** Photos closer together than a finger share one circle. */
    const makeGroups = (width, height) => {
      const cells = new Map();
      for (const point of points) {
        const left = (point.x - view.x) * view.scale + width / 2;
        const top = (point.y - view.y) * view.scale + height / 2;
        const key = `${Math.floor((point.x * view.scale) / 64)} ${Math.floor((point.y * view.scale) / 64)}`;
        const cell = cells.get(key) ?? { points: [], left: 0, top: 0 };
        cell.points.push(point);
        cell.left += left;
        cell.top += top;
        cells.set(key, cell);
      }
      return [...cells.values()].map((cell) => ({ points: cell.points, left: cell.left / cell.points.length, top: cell.top / cell.points.length, radius: Math.min(34, 16 + Math.log2(cell.points.length) * 2.4) }));
    };

    const draw = () => {
      const { clientWidth: width, clientHeight: height } = box;
      const ratio = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.fillStyle = colour('--map-sea');
      context.fillRect(0, 0, width, height);
      const edge = 40 / view.scale;
      const seen = { left: view.x - width / 2 / view.scale - edge, right: view.x + width / 2 / view.scale + edge, top: view.y - height / 2 / view.scale - edge, bottom: view.y + height / 2 / view.scale + edge };
      const limits = [[0, seen.left, 1], [0, seen.right, -1], [1, seen.top, 1], [1, seen.bottom, -1]];
      context.beginPath();
      for (const { points: border, box: around } of land) {
        if (around.right < seen.left || around.left > seen.right || around.bottom < seen.top || around.top > seen.bottom) {
          continue;
        }
        const isWhole = around.left >= seen.left && around.right <= seen.right && around.top >= seen.top && around.bottom <= seen.bottom;
        const shown = isWhole ? border : cut(border, limits);
        let last;
        for (let index = 0; index < shown.length; index += 2) {
          const x = (shown[index] - view.x) * view.scale + width / 2;
          const y = (shown[index + 1] - view.y) * view.scale + height / 2;
          if (!last) {
            context.moveTo(x, y);
          } else if (Math.abs(x - last.x) + Math.abs(y - last.y) < 0.8) {
            continue;
          } else {
            context.lineTo(x, y);
          }
          last = { x, y };
        }
        context.closePath();
      }
      context.fillStyle = colour('--map-land');
      context.fill('evenodd');
      context.lineWidth = 1;
      context.strokeStyle = colour('--map-border');
      context.stroke();
      groups = makeGroups(width, height);
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      for (const group of groups) {
        const isChosen = chosen && group.points.some(({ id }) => chosen.has(id));
        context.beginPath();
        context.arc(group.left, group.top, group.radius, 0, Math.PI * 2);
        context.fillStyle = colour(isChosen ? '--sandook-gold' : '--color-main-background');
        context.fill();
        context.lineWidth = 3;
        context.strokeStyle = colour('--sandook-green');
        context.stroke();
        context.fillStyle = isChosen ? '#16302b' : colour('--color-main-text');
        context.font = `700 14px ${getComputedStyle(page).fontFamily}`;
        context.fillText(group.points.length > 9999 ? `${Math.floor(group.points.length / 1000)}k` : group.points.length, group.left, group.top + 1);
        const [city] = [...Map.groupBy(group.points.filter((point) => point.city), (point) => point.city)].toSorted((a, b) => b[1].length - a[1].length)[0] ?? [];
        if (city) {
          context.textAlign = 'left';
          context.font = `600 14px ${getComputedStyle(page).fontFamily}`;
          context.lineWidth = 4;
          context.strokeStyle = colour('--map-land');
          context.strokeText(city, group.left + group.radius + 7, group.top + 1);
          context.fillStyle = colour('--color-main-text');
          context.fillText(city, group.left + group.radius + 7, group.top + 1);
          context.textAlign = 'center';
        }
      }
    };

    let isPlanned = false;
    const plan = () => {
      if (!isPlanned) {
        isPlanned = true;
        requestAnimationFrame(() => {
          isPlanned = false;
          draw();
        });
      }
    };
    const move = (changes) => {
      const smallest = Math.max(box.clientWidth, box.clientHeight) / WORLD;
      const scale = Math.min(NEAREST, Math.max(smallest, changes.scale ?? view.scale));
      view = { scale, x: Math.min(WORLD, Math.max(0, changes.x ?? view.x)), y: Math.min(WORLD, Math.max(0, changes.y ?? view.y)) };
      plan();
    };
    const zoom = (factor, left = box.clientWidth / 2, top = box.clientHeight / 2) => {
      const x = view.x + (left - box.clientWidth / 2) / view.scale;
      const y = view.y + (top - box.clientHeight / 2) / view.scale;
      const smallest = Math.max(box.clientWidth, box.clientHeight) / WORLD;
      const scale = Math.min(NEAREST, Math.max(smallest, view.scale * factor));
      move({ scale, x: x - (left - box.clientWidth / 2) / scale, y: y - (top - box.clientHeight / 2) / scale });
    };
    const fit = (some) => {
      const xs = some.map(({ x }) => x);
      const ys = some.map(({ y }) => y);
      const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      // Never so close that only plain land is left around the photos.
      const scale = Math.min(box.clientWidth / Math.max(40, right - left), box.clientHeight / Math.max(40, bottom - top)) * 0.7;
      move({ scale, x: (left + right) / 2, y: (top + bottom) / 2 });
    };

    const choose = async (group) => {
      chosen = new Set(group.points.map(({ id }) => id));
      plan();
      const ids = [...chosen].slice(0, 60);
      const assets = (await Promise.all(ids.map((id) => askPhotos(`/assets/${id}`).catch(() => undefined)))).filter(Boolean);
      grid?.close();
      grid = await new Grid({ scroller: list, onOpen: openPhoto }).show(fromList(assets));
      fill(list, h('p', {}, countPhotos(chosen.size), chosen.size > ids.length && `. The first ${ids.length} are shown; zoom in for the others.`), grid.element);
    };

    const pointers = new Map();
    let hasMoved = false;
    canvas.addEventListener('pointerdown', (event) => {
      canvas.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
      hasMoved = false;
    });
    canvas.addEventListener('pointermove', (event) => {
      const last = pointers.get(event.pointerId);
      if (!last) {
        return;
      }
      const now = { x: event.offsetX, y: event.offsetY };
      if (pointers.size === 2) {
        const [, other] = [...pointers].find(([id]) => id !== event.pointerId);
        const getGap = (point) => Math.hypot(point.x - other.x, point.y - other.y);
        zoom(getGap(now) / Math.max(1, getGap(last)), (now.x + other.x) / 2, (now.y + other.y) / 2);
        hasMoved = true;
      } else if (hasMoved || Math.hypot(now.x - last.x, now.y - last.y) > 4) {
        hasMoved = true;
        move({ x: view.x - (now.x - last.x) / view.scale, y: view.y - (now.y - last.y) / view.scale });
      } else {
        return;
      }
      pointers.set(event.pointerId, now);
    });
    const release = (event) => {
      pointers.delete(event.pointerId);
      if (event.type === 'pointerup' && !hasMoved) {
        const group = groups.find(({ left, top, radius }) => Math.hypot(left - event.offsetX, top - event.offsetY) <= radius + 6);
        if (group) {
          void choose(group);
        }
      }
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        zoom(1.0016 ** -event.deltaY, event.offsetX, event.offsetY);
      },
      { passive: false },
    );
    canvas.addEventListener('keydown', (event) => {
      const step = 80 / view.scale;
      const moves = { ArrowLeft: { x: view.x - step }, ArrowRight: { x: view.x + step }, ArrowUp: { y: view.y - step }, ArrowDown: { y: view.y + step } };
      if (moves[event.key]) {
        event.preventDefault();
        move(moves[event.key]);
      } else if (event.key === '+' || event.key === '-') {
        zoom(event.key === '+' ? 1.5 : 1 / 1.5);
      }
    });
    buttons.append(
      h('button', { type: 'button', 'aria-label': 'Zoom in', onclick: () => zoom(1.8) }, '+'),
      h('button', { type: 'button', 'aria-label': 'Zoom out', onclick: () => zoom(1 / 1.8) }, '−'),
      h('button', { type: 'button', class: 'all', onclick: () => fit(points) }, 'Show all'),
    );

    const watcher = new ResizeObserver(plan);
    watcher.observe(box);
    fit(points);
    void choose({ points: groups.toSorted((a, b) => b.points.length - a.points.length)[0]?.points ?? points });
    return () => {
      watcher.disconnect();
      grid?.close();
    };
  };

  window.Sandook.showMap = show;
})();
