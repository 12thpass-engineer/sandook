// SPDX-License-Identifier: AGPL-3.0-or-later
// For admins: the background work for photos and videos, and how it is done.
(() => {
  'use strict';

  const { h, own, ask, attempt, say, confirm, makeHead } = window.Sandook;
  const REFRESH_MS = 2000;

  const askAdmin = (body) => ask(own('/admin'), { method: 'POST', body });

  const JOBS = [
    { queue: 'thumbnailGeneration', name: 'Make thumbnails', about: 'Small and large pictures of every photo and video' },
    { queue: 'videoConversion', name: 'Convert videos', about: 'Makes videos play on every device' },
    { queue: 'metadataExtraction', name: 'Read date and place', about: 'Reads when and where a photo was taken' },
    { queue: 'library', name: 'Check folders for changes', about: 'Looks for new, moved and deleted files', isWhole: true },
    { queue: 'smartSearch', name: 'Search by words', about: 'Lets people search for things like beach or birthday', needsWords: true },
    { queue: 'faceDetection', name: 'Find faces', about: 'Finds the faces in photos', needsWords: true },
    { queue: 'facialRecognition', name: 'Group faces into people', about: 'Puts the faces of one person together', needsWords: true, hasNoLimit: true },
  ];

  const tasks = async (page) => {
    const pauseAll = h('button', { type: 'button', class: 'main' });
    page.append(makeHead('Background tasks', 'What this PC is working on for photos and videos', pauseAll).element);
    const cards = new Map();
    let last;

    const act = (body) =>
      attempt(async () => {
        await askAdmin(body);
        await refresh();
      }, 'The task could not be changed.');

    for (const job of JOBS) {
      const [active, waiting, state, failed, limit] = ['strong', 'strong', 'span', 'p', 'strong'].map((tag) => h(tag));
      failed.className = 'problem';
      const buttons = h('div', { class: 'buttons' });
      const change = (step) =>
        attempt(async () => {
          const now = last.settings.job[job.queue].concurrency;
          await askAdmin({ action: 'save', settings: { job: { [job.queue]: { concurrency: Math.min(16, Math.max(1, now + step)) } } } });
          await refresh();
        }, 'The number could not be changed.');
      const card = h(
        'section',
        { class: 'job' },
        h('div', { class: 'what' }, h('h2', {}, job.name), h('p', {}, job.about), h('div', { class: 'numbers' }, h('span', {}, state, active), h('span', {}, waiting, 'Waiting')), failed),
        !job.hasNoLimit && h('div', { class: 'limit' }, 'At once', h('button', { type: 'button', class: 'plain', 'aria-label': `Fewer at once: ${job.name}`, onclick: () => change(-1) }, '−'), limit, h('button', { type: 'button', class: 'plain', 'aria-label': `More at once: ${job.name}`, onclick: () => change(1) }, '+')),
        buttons,
      );
      cards.set(job.queue, { active, waiting, state, failed, limit, buttons, card });
      page.append(card);
    }

    const draw = () => {
      for (const job of JOBS) {
        const card = cards.get(job.queue);
        const queue = last.queues.find(({ name }) => name === job.queue);
        card.card.hidden = !queue || (job.needsWords && !last.isSearchByWordsReady);
        if (!queue) {
          continue;
        }
        const { active, waiting, delayed, failed } = queue.statistics;
        const isBusy = active + waiting + delayed > 0;
        card.active.textContent = active.toLocaleString();
        card.waiting.textContent = (waiting + delayed).toLocaleString();
        card.state.textContent = queue.isPaused ? 'Paused' : isBusy ? 'Working' : 'Idle';
        card.failed.textContent = failed > 0 ? `${failed.toLocaleString()} didn’t work` : '';
        card.limit.textContent = last.settings.job[job.queue]?.concurrency ?? '';
        const button = (label, action, isMain) => h('button', { type: 'button', class: isMain ? 'main' : 'plain', onclick: action }, label);
        const redo = async () => {
          if (await confirm(`${job.name} again for everything?`, 'This can take hours with many photos. People can keep using Sandook meanwhile.', 'Start')) {
            await act({ action: 'start', queue: job.queue, isForced: true });
          }
        };
        const key = `${queue.isPaused} ${isBusy} ${failed > 0}`;
        if (card.key !== key) {
          card.key = key;
          card.buttons.replaceChildren(
            ...(queue.isPaused
              ? [button('Resume', () => act({ action: 'resume', queue: job.queue }), true)]
              : isBusy
                ? [button('Pause', () => act({ action: 'pause', queue: job.queue }), true)]
                : [button(job.isWhole ? 'Check now' : 'Only missing', () => act({ action: 'start', queue: job.queue }), true)]),
            ...(isBusy || failed > 0 ? [button('Clear', () => act({ action: 'clear', queue: job.queue }))] : job.isWhole || queue.isPaused ? [] : [button('Redo all', redo)]),
          );
        }
      }
      const isAnyOn = last.queues.some(({ isPaused }) => !isPaused);
      pauseAll.textContent = isAnyOn ? 'Pause everything' : 'Resume everything';
      pauseAll.onclick = () =>
        attempt(async () => {
          await Promise.all(last.queues.map(({ name }) => askAdmin({ action: isAnyOn ? 'pause' : 'resume', queue: name })));
          await refresh();
        }, 'The tasks could not be changed.');
    };
    const refresh = async () => {
      last = await askAdmin({ action: 'read' });
      draw();
    };
    await refresh();
    const timer = setInterval(() => document.visibilityState === 'visible' && void refresh().catch((error) => console.error(error)), REFRESH_MS);
    return () => clearInterval(timer);
  };

  const QUALITY = [
    ['Small files', 60],
    ['Normal', 80],
    ['High', 92],
  ];
  const FIELDS = {
    videos: {
      title: 'Videos',
      about: 'How videos are prepared. The original file always stays as it is.',
      fields: [
        { path: ['ffmpeg', 'transcode'], name: 'Which videos to convert', about: 'Converted videos take extra space', options: [['Only those that may not play', 'required'], ['Also those above the chosen size', 'optimal'], ['Every video', 'all'], ['None', 'disabled']] },
        { path: ['ffmpeg', 'targetResolution'], name: 'Size of the converted video', about: 'Larger looks better and takes more space', options: [['480p', '480'], ['720p', '720'], ['1080p', '1080'], ['1440p', '1440'], ['4K', '2160'], ['As the original', 'original']] },
        { path: ['ffmpeg', 'targetVideoCodec'], name: 'Video format', about: 'H.264 plays on the most devices', options: [['H.264', 'h264'], ['HEVC', 'hevc'], ['AV1', 'av1']] },
        { path: ['ffmpeg', 'crf'], name: 'Quality', about: 'Better quality takes more space', options: [['Small files', 28], ['Normal', 23], ['High', 18]] },
        { path: ['ffmpeg', 'accel'], name: 'Graphics card', about: 'Converts faster and leaves the processor free. If it fails, the processor is used.', options: [['Not used', 'disabled'], ['NVIDIA', 'nvenc'], ['Intel', 'qsv'], ['AMD', 'amf']] },
      ],
    },
    thumbnails: {
      title: 'Thumbnails',
      about: 'How small pictures are made. Changes count for new photos, or for all with Redo all.',
      fields: [
        { path: ['image', 'thumbnail', 'size'], name: 'Small picture', about: 'Used in the timeline', options: [['Small', 250], ['Normal', 360], ['Large', 480], ['Very large', 720]] },
        { path: ['image', 'thumbnail', 'quality'], name: 'Quality of small pictures', about: 'Better quality takes more space', options: QUALITY },
        { path: ['image', 'preview', 'size'], name: 'Large picture', about: 'Used when one photo is open', options: [['720p', 720], ['1080p', 1080], ['1440p', 1440], ['4K', 2160]] },
        { path: ['image', 'preview', 'quality'], name: 'Quality of large pictures', about: 'Better quality takes more space', options: QUALITY },
        { path: ['image', 'fullsize', 'enabled'], name: 'Full-size copy of iPhone and RAW photos', about: 'For zooming in on photos a browser can’t open itself' },
      ],
    },
    nightly: {
      title: 'Nightly tasks',
      about: 'Work that runs once a day. If the PC was off, it runs soon after the next start.',
      fields: [
        { path: ['nightlyTasks', 'startTime'], name: 'Start at', about: 'Choose a time when the PC is on', type: 'time' },
        { path: ['nightlyTasks', 'missingThumbnails'], name: 'Make missing thumbnails', about: 'Tries photos again that have none' },
        { path: ['nightlyTasks', 'clusterNewFaces'], name: 'Group new faces', about: 'Adds new faces to the right person' },
        { path: ['nightlyTasks', 'databaseCleanup'], name: 'Clean up the database', about: 'Removes old entries that are no longer used' },
      ],
    },
  };

  const settings = async (page, name, { hasHead = true } = {}) => {
    const { title, about, fields } = FIELDS[name];
    if (hasHead) {
      page.append(makeHead(title, about).element);
    }
    const { settings: now } = await askAdmin({ action: 'read' });
    const save = async (path, value) => {
      const body = path.toReversed().reduce((inner, key) => ({ [key]: inner }), value);
      await askAdmin({ action: 'save', settings: body });
      say('Saved.');
    };
    page.append(
      h(
        'div',
        { class: 'settings' },
        fields.map(({ path, name: label, about: help, options, type }) => {
          const value = path.reduce((inner, key) => inner?.[key], now);
          let field;
          if (options) {
            const known = options.some(([, option]) => option === value) ? options : [...options, [String(value), value]];
            field = h('select', {}, known.map(([text, option]) => h('option', { value: String(option), selected: option === value }, text)));
            field.addEventListener('change', () => attempt(() => save(path, known.find(([, option]) => String(option) === field.value)[1]), 'The setting could not be saved.'));
          } else if (type === 'time') {
            field = h('input', { type: 'time', value, required: true });
            field.addEventListener('change', () => field.value && attempt(() => save(path, field.value), 'The time could not be saved.'));
          } else {
            field = h('input', { type: 'checkbox', checked: value === true });
            field.addEventListener('change', () => attempt(() => save(path, field.checked), 'The setting could not be saved.'));
          }
          return h('label', {}, h('span', {}, h('strong', {}, label), h('small', {}, help)), field);
        }),
      ),
    );
  };

  const BULK = {
    'folders-check': ['Check folders for changes', 'Finds photos that were added, moved or deleted with File Explorer'],
    'thumbnails-missing': ['Make missing thumbnails', 'Tries photos again that have none'],
    'videos-missing': ['Convert videos that are left', 'Tries videos again that can’t be played yet'],
    'details-missing': ['Read missing dates and places', 'Tries photos again that have none'],
    'thumbnails-all': ['Make all thumbnails again', 'Only needed after changing their size. Can take hours.'],
    'videos-all': ['Convert all videos again', 'Only needed after changing their settings. Can take very long.'],
  };
  const REPEATS = [['Off', 'off'], ['Every day', 'daily'], ...['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => [`Every ${day}`, `weekly-${index}`]), ['Every first of the month', 'monthly']];

  const schedules = async (page) => {
    page.append(makeHead('Schedules', 'When this PC does bulk work by itself. New uploads are always prepared right away and go first. If the PC was off, the work starts soon after the next start.').element);
    const { schedules: list } = await askAdmin({ action: 'schedules' });
    page.append(
      h(
        'div',
        { class: 'settings schedules' },
        list.map(({ id, repeat, at }) => {
          const [name, about] = BULK[id];
          const day = h('select', { 'aria-label': `When: ${name}` }, REPEATS.map(([text, value]) => h('option', { value, selected: value === repeat }, text)));
          const time = h('input', { type: 'time', value: at, required: true, 'aria-label': `Time: ${name}`, hidden: repeat === 'off' });
          const save = () =>
            time.value &&
            attempt(async () => {
              await askAdmin({ action: 'schedule', schedule: { id, repeat: day.value, at: time.value } });
              time.hidden = day.value === 'off';
              say('Saved.');
            }, 'The schedule could not be saved.');
          day.addEventListener('change', save);
          time.addEventListener('change', save);
          return h('div', { class: 'line', 'data-id': id }, h('span', {}, h('strong', {}, name), h('small', {}, about)), h('span', { class: 'when' }, day, time));
        }),
      ),
      h('h2', {}, 'Small nightly work'),
    );
    await settings(page, 'nightly', { hasHead: false });
  };

  const TYPES = [
    ['photos', 'Photos', 'JPG, PNG, HEIC from iPhones, RAW from cameras and more'],
    ['videos', 'Videos', 'MP4, MOV, MKV and more'],
    ['music', 'Music and recordings', 'MP3, M4A, WAV and more'],
    ['documents', 'Documents', 'PDF, text, Word, Excel, PowerPoint and similar'],
    ['archives', 'Packed files', 'ZIP, RAR and 7Z. These can have programs inside, so they are off at first.'],
  ];
  const types = async (page) => {
    page.append(makeHead('File types', 'What people can upload, open and share. Programs such as EXE and BAT files are never allowed. Files that are already there are not deleted.').element);
    const { groups } = await ask(own('/file-types'));
    page.append(
      h(
        'div',
        { class: 'settings' },
        TYPES.map(([id, name, about]) => {
          const tick = h('input', { type: 'checkbox', checked: groups[id] });
          tick.addEventListener('change', async () => {
            const isSaved = await attempt(() => ask(own(`/file-types/${id}`), { method: 'PUT', body: { isOn: tick.checked } }).then(() => true), 'The choice could not be saved.');
            if (isSaved) {
              say('Saved.');
            } else {
              tick.checked = !tick.checked;
            }
          });
          return h('label', {}, h('span', {}, h('strong', {}, name), h('small', {}, about)), tick);
        }),
      ),
    );
  };

  Object.assign(window.Sandook.pages, { schedules, types, tasks, 'set-videos': (page) => settings(page, 'videos'), 'set-thumbnails': (page) => settings(page, 'thumbnails') });
})();
