// SPDX-License-Identifier: AGPL-3.0-or-later
// The street map, made with MapLibre as in Immich. Its pictures come from openfreemap.org, so that site can see which
// part of the world is looked at, but never the photos. Without internet the simple map from this PC is shown.
(() => {
  'use strict';

  const { h, fill, askPhotos, Grid, fromList, countPhotos, showMap: showSimpleMap } = window.Sandook;
  const STYLES = { light: 'https://tiles.openfreemap.org/styles/liberty', dark: 'https://tiles.openfreemap.org/styles/dark' };
  const LONGEST_WAIT_MS = 12_000;
  const MOST_SHOWN = 60;
  const folder = OC.filePath('sandook', 'maplibre', 'maplibre-gl.mjs');

  let library;
  const getLibrary = () => {
    library ??= import(folder).then((loaded) => {
      document.head.append(h('link', { rel: 'stylesheet', href: folder.replace(/\.mjs$/, '.css') }));
      return loaded.default ?? loaded;
    });
    return library;
  };

  const isDark = (page) => {
    const [red, green, blue] = getComputedStyle(page.closest('#sandook')).backgroundColor.match(/\d+/g).map(Number);
    return red + green + blue < 300;
  };

  const show = async (page, options) => {
    const markers = await askPhotos('/map/markers?withPartners=true');
    if (markers.length === 0 || !navigator.onLine) {
      return showSimpleMap(page, options);
    }
    const place = h('div', { class: 'streets' });
    const list = h('div', { class: 'found' });
    const parts = h('div', { class: 'map-page' }, h('div', { class: 'map' }, place), list);
    page.append(parts);
    let map;
    try {
      const maplibre = await getLibrary();
      const bounds = new maplibre.LngLatBounds();
      for (const { lon, lat } of markers) {
        bounds.extend([lon, lat]);
      }
      map = new maplibre.Map({ container: place, style: STYLES[isDark(page) ? 'dark' : 'light'], bounds, fitBoundsOptions: { padding: 60, maxZoom: 11 }, attributionControl: { compact: true } });
      map.addControl(new maplibre.NavigationControl({ showCompass: false }), 'bottom-right');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('the street map took too long')), LONGEST_WAIT_MS);
        map.once('load', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } catch (error) {
      console.warn(`Showing the simple map instead: ${error.message}`);
      map?.remove();
      parts.remove();
      return showSimpleMap(page, options);
    }

    let grid;
    let turn = 0;
    const choose = async (ids) => {
      const mine = ++turn;
      const assets = (await Promise.all(ids.slice(0, MOST_SHOWN).map((id) => askPhotos(`/assets/${id}`).catch(() => undefined)))).filter(Boolean);
      const next = await new Grid({ scroller: list, onOpen: options.openPhoto }).show(fromList(assets));
      if (mine !== turn) {
        next.close();
        return;
      }
      grid?.close();
      grid = next;
      fill(list, h('p', {}, countPhotos(ids.length), ids.length > MOST_SHOWN && `. The newest ${MOST_SHOWN} are shown; zoom in for the others.`), grid.element);
    };

    map.addSource('photos', {
      type: 'geojson',
      cluster: true,
      clusterRadius: 50,
      data: { type: 'FeatureCollection', features: markers.map(({ id, lat, lon }) => ({ type: 'Feature', properties: { id }, geometry: { type: 'Point', coordinates: [lon, lat] } })) },
    });
    const colours = { 'circle-color': '#f5b02e', 'circle-stroke-color': '#12473f', 'circle-stroke-width': 3 };
    map.addLayer({ id: 'groups', type: 'circle', source: 'photos', filter: ['has', 'point_count'], paint: { ...colours, 'circle-radius': ['step', ['get', 'point_count'], 18, 10, 22, 100, 27, 1000, 33] } });
    map.addLayer({ id: 'numbers', type: 'symbol', source: 'photos', filter: ['has', 'point_count'], layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-allow-overlap': true }, paint: { 'text-color': '#16302b' } });
    map.addLayer({ id: 'singles', type: 'circle', source: 'photos', filter: ['!', ['has', 'point_count']], paint: { ...colours, 'circle-radius': 11 } });

    map.on('click', 'groups', async ({ features: [group] }) => {
      const photos = await map.getSource('photos').getClusterLeaves(group.properties.cluster_id, 10_000, 0);
      void choose(photos.map(({ properties }) => properties.id));
    });
    map.on('click', 'singles', ({ features }) => void choose(features.map(({ properties }) => properties.id)));
    for (const layer of ['groups', 'singles']) {
      map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
    }
    const watcher = new ResizeObserver(() => map.resize());
    watcher.observe(place);
    void choose(markers.map(({ id }) => id));
    return () => {
      watcher.disconnect();
      grid?.close();
      map.remove();
    };
  };

  window.Sandook.showMap = show;
})();
