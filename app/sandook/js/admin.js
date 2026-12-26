// SPDX-License-Identifier: AGPL-3.0-or-later
// For admins: the background work for photos and videos, and how it is done.
(() => {
  'use strict';

  const { h, own, ask, attempt, say, confirm, makeHead } = window.Sandook;
  const REFRESH_MS = 2000;

  const askAdmin = (body) => ask(own('/admin'), { method: 'POST', body });

  const JOBS = [
    { queue: 'thumbnailGeneration', name: 'Make thumbnails' },
    { queue: 'videoConversion', name: 'Convert videos' },
    { queue: 'metadataExtraction', name: 'Read date and place' },
    { queue: 'library', name: 'Check folders for changes', about: 'Looks for new, moved and deleted files', isWhole: true },
    { queue: 'smartSearch', name: 'Search by words', about: 'Lets people search for things like beach or birthday', needsWords: true },
    { queue: 'faceDetection', name: 'Find faces', needsWords: true },
    { queue: 'facialRecognition', name: 'Group faces into people', needsWords: true },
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
      const [active, waiting, state, failed] = ['strong', 'strong', 'span', 'p'].map((tag) => h(tag));
      failed.className = 'problem';
      const buttons = h('div', { class: 'buttons' });
      const card = h(
        'section',
        { class: 'job' },
        h('div', { class: 'what' }, h('h2', {}, job.name), job.about && h('p', {}, job.about), h('div', { class: 'numbers' }, h('span', {}, state, active), h('span', {}, waiting, 'Waiting')), failed),
        buttons,
      );
      cards.set(job.queue, { active, waiting, state, failed, buttons, card });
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

  const VIDEO_FIELDS = [
    { key: 'transcode', name: 'Which videos to convert', about: 'Converted videos take extra space. The original file always stays as it is.', options: [['Only those that may not play', 'required'], ['Every video', 'all'], ['None', 'disabled']] },
    { key: 'accel', name: 'Graphics card', about: 'Converts faster and leaves the processor free. If it fails, the processor is used.', options: [['Not used', 'disabled'], ['NVIDIA', 'nvenc'], ['Intel', 'qsv'], ['AMD', 'amf']] },
  ];

  const videoSettings = (now) =>
    h(
      'div',
      { class: 'settings' },
      VIDEO_FIELDS.map(({ key, name, about, options }) => {
        const value = now[key];
        // A value chosen earlier that is no longer offered is still shown.
        const known = options.some(([, option]) => option === value) ? options : [...options, [String(value), value]];
        const field = h('select', {}, known.map(([text, option]) => h('option', { value: option, selected: option === value }, text)));
        field.addEventListener('change', () =>
          attempt(async () => {
            await askAdmin({ action: 'save', settings: { ffmpeg: { [key]: field.value } } });
            say('Saved.');
          }, 'The setting could not be saved.'),
        );
        return h('label', {}, h('span', {}, h('strong', {}, name), h('small', {}, about)), field);
      }),
    );

  /** All upkeep follows one choice. Each part starts some minutes after the one before. */
  const UPKEEP = ['folders-check', 'thumbnails-missing', 'videos-missing', 'details-missing'];
  const MINUTES_APART = 15;
  const REPEATS = [['Off', 'off'], ['Every day', 'daily'], ...['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => [`Every ${day}`, `weekly-${index}`]), ['Every first of the month', 'monthly']];

  const addMinutes = (time, minutes) => {
    const [hours, rest] = time.split(':').map(Number);
    const total = (hours * 60 + rest + minutes) % (24 * 60);
    return [Math.floor(total / 60), total % 60].map((part) => String(part).padStart(2, '0')).join(':');
  };

  const regularCheck = ({ repeat, at }) => {
    const day = h('select', { 'aria-label': 'How often' }, REPEATS.map(([text, value]) => h('option', { value, selected: value === repeat }, text)));
    const time = h('input', { type: 'time', value: at, required: true, 'aria-label': 'Time', hidden: repeat === 'off' });
    const save = () =>
      time.value &&
      attempt(async () => {
        for (const [index, id] of UPKEEP.entries()) {
          await askAdmin({ action: 'schedule', schedule: { id, repeat: day.value, at: addMinutes(time.value, index * MINUTES_APART) } });
        }
        time.hidden = day.value === 'off';
        say('Saved.');
      }, 'The choice could not be saved.');
    day.addEventListener('change', save);
    time.addEventListener('change', save);
    const about = 'Looks for files changed with File Explorer, and prepares photos and videos that were missed. If the PC was off, this runs soon after the next start.';
    return h('div', { class: 'settings' }, h('div', { class: 'line' }, h('span', {}, h('strong', {}, 'Check folders and finish what is left'), h('small', {}, about)), h('span', { class: 'when' }, day, time)));
  };

  const TYPES = [
    ['photos', 'Photos', 'JPG, PNG, HEIC from iPhones, RAW from cameras and more'],
    ['videos', 'Videos', 'MP4, MOV, MKV and more'],
    ['music', 'Music and recordings', 'MP3, M4A, WAV and more'],
    ['documents', 'Documents', 'PDF, text, Word, Excel, PowerPoint and similar'],
    ['archives', 'Packed files', 'ZIP, RAR and 7Z. These can have programs inside, so they are off at first.'],
  ];
  const fileTypes = (groups) =>
    h(
      'div',
      { class: 'settings types' },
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
    );

  const settings = async (page) => {
    page.append(makeHead('Settings', 'How videos are prepared, when this PC checks for changes, and what can be uploaded.').element);
    const [{ settings: now }, { schedules }, { groups }] = await Promise.all([askAdmin({ action: 'read' }), askAdmin({ action: 'schedules' }), ask(own('/file-types'))]);
    page.append(
      h('h2', {}, 'Videos'),
      videoSettings(now.ffmpeg),
      h('h2', {}, 'Regular check'),
      regularCheck(schedules.find(({ id }) => id === UPKEEP[0])),
      h('h2', {}, 'File types'),
      h('p', {}, 'What people can upload, open and share. Programs such as EXE and BAT files are never allowed. Files that are already there are not deleted.'),
      fileTypes(groups),
    );
  };

  Object.assign(window.Sandook.pages, { tasks, settings });
})();
