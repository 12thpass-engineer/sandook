// Decides whether this PC can run Nextcloud, and how much of it Nextcloud may use.
// Nextcloud's own minimums, plus what the database and Windows need.
import { availableParallelism, totalmem } from 'node:os';
import path from 'node:path';

const GIB = 1024 ** 3;

const gigabytes = (bytes) => `${Math.floor(bytes / GIB)} GB`;

const checkWindows = ({ name, build, is64Bit, isArm }) => {
  const value = `${name}, build ${build}`;
  const need = 'Windows 10 or 11, 64-bit';
  if (!is64Bit || build < 18_362) {
    return { value, need, status: 'bad', note: 'Update Windows, then check again.' };
  }
  if (isArm) {
    return { value, need, status: 'warn', note: 'This PC has an ARM processor, so Sandook will run slower.' };
  }
  return { value, need, status: 'good' };
};

const checkProcessor = ({ name, cores, threads, hasSse42 }) => {
  const value = `${name}, ${cores} ${cores === 1 ? 'core' : 'cores'}`;
  const need = '2 cores, 4 recommended';
  if (!hasSse42) {
    return { value, need, status: 'bad', note: 'This processor is too old. Sandook needs one made after about 2012.' };
  }
  if (threads < 2) {
    return { value, need, status: 'bad', note: 'Sandook needs a processor with at least 2 cores.' };
  }
  if (cores < 4) {
    return { value, need, status: 'warn', note: 'With several people at once it will be slower.' };
  }
  return { value, need, status: 'good' };
};

const checkMemory = ({ installedMb }) => {
  const value = `${Math.round(installedMb / 1024)} GB`;
  const need = '8 GB, 16 GB recommended';
  if (installedMb < 5.5 * 1024) {
    return { value, need, status: 'bad', note: 'Windows and Sandook would run out of memory.' };
  }
  if (installedMb < 11.5 * 1024) {
    return { value, need, status: 'warn', note: 'Close other large programs while many photos are added.' };
  }
  return { value, need, status: 'good' };
};

const checkDrive = (drive) => {
  if (!drive) {
    return { value: 'None found', need: '10 GB free, SSD recommended', status: 'bad', note: 'Sandook needs a drive that stays connected.' };
  }
  const { root, freeBytes, isSolidState } = drive;
  const kind = isSolidState === false ? 'hard disk' : isSolidState ? 'SSD' : 'drive';
  const value = `${root.replace('\\', '')} ${kind}, ${gigabytes(freeBytes)} free`;
  const need = '10 GB free, SSD recommended';
  if (freeBytes < 10 * GIB) {
    return { value, need, status: 'bad', note: `Free up some space on ${root.replace('\\', '')}, then check again.` };
  }
  if (isSolidState === false) {
    return { value, need, status: 'warn', note: 'Searching and scrolling are faster with an SSD.' };
  }
  return { value, need, status: 'good' };
};

const checkGraphics = (graphics) => {
  const need = 'Optional';
  const best = pickGraphics(graphics);
  if (best) {
    return { value: best.name, need, status: 'good', note: 'Used to convert videos faster.' };
  }
  const found = graphics.find(({ isDedicated }) => isDedicated) ?? graphics[0];
  if (found) {
    return { value: found.name, need, status: 'info', note: `${found.reason} The processor converts videos instead.` };
  }
  return { value: 'None found', need, status: 'info', note: 'The processor converts videos instead.' };
};

/** The dedicated graphics card with the most memory, or else a built-in one, among those that passed the test. */
export const pickGraphics = (graphics) =>
  graphics
    .filter(({ works }) => works)
    .toSorted((a, b) => Number(b.isDedicated) - Number(a.isDedicated) || b.memoryMb - a.memoryMb)[0];

/** Below this Sandook itself runs out of memory. */
const getLeastMemoryMb = (totalMb) => (totalMb < 7.5 * 1024 ? 4 : 5) * 1024;

/** The shares of this PC the user can choose from, in percent. */
export const getLimits = ({ processor, memory }) => {
  const least = Math.min(75, Math.ceil((getLeastMemoryMb(memory.usableMb) / memory.usableMb) * 20) * 5);
  return {
    cpu: { least: 20, most: 100, suggested: 50, threads: processor.threads },
    memory: { least, most: 90, suggested: Math.max(least, 50), totalGb: memory.usableMb / 1024 },
    graphics: { least: 20, most: 100, suggested: 80 },
  };
};

/** What the chosen shares come to on this PC. */
export const resolveResources = ({ cpuPercent, memoryPercent }) => {
  const totalMb = totalmem() / 1024 ** 2;
  return {
    cpus: Math.max(2, Math.round((availableParallelism() * cpuPercent) / 100)),
    memoryMb: Math.round(Math.max(getLeastMemoryMb(totalMb), (totalMb * memoryPercent) / 100)),
  };
};

export const assess = (hardware, graphics = []) => {
  // Where Nextcloud would suggest to keep its folder.
  const [drive] = hardware.drives.filter(({ isRemovable }) => !isRemovable).toSorted((a, b) => b.freeBytes - a.freeBytes);
  const rows = [
    { name: 'Windows', ...checkWindows(hardware.windows) },
    { name: 'Processor', ...checkProcessor(hardware.processor) },
    { name: 'Memory', ...checkMemory(hardware.memory) },
    { name: 'Storage drive', ...checkDrive(drive) },
    { name: 'Graphics card', ...checkGraphics(graphics) },
  ];
  const verdict = rows.some(({ status }) => status === 'bad')
    ? 'blocked'
    : rows.some(({ status }) => status === 'warn')
      ? 'limited'
      : 'ready';
  return { verdict, rows, limits: getLimits(hardware) };
};

/** Beside the folders already on this PC, or else on the drive with the most free space. */
export const suggestLocation = ({ drives, userFolder }, folders) => {
  const roots = folders.map((folder) => path.parse(folder).root.toLowerCase());
  const usable = drives.filter(({ isRemovable }) => !isRemovable).toSorted((a, b) => b.freeBytes - a.freeBytes);
  const drive = usable.find(({ root }) => roots.includes(root.toLowerCase())) ?? usable[0];
  return drive.isSystem ? path.join(userFolder, 'Sandook') : path.join(drive.root, 'Sandook');
};

/** Shares the memory and processor threads the user allows between the programs Nextcloud is made of. */
export const planResources = ({ cpus, memoryMb }) => {
  const share = (fraction, least, most) => Math.round(Math.min(most, Math.max(least, memoryMb * fraction)));
  const databaseMb = share(0.125, 128, 2048);
  // Each worker answers one request at a time and usually needs about 100 MB, but much more for a large photo.
  // Half of the memory is for photos and videos.
  const workers = Math.max(4, Math.min(cpus * 3, Math.floor((memoryMb / 2 - databaseMb) / 200), 16));
  return {
    workers,
    // Six people at most, each with the chat open in a few places. A waiting chat takes about 60 MB.
    chatWorkers: Math.max(8, Math.min(20, Math.floor(memoryMb / 512))),
    workerMemoryMb: 512,
    recognitionThreads: Math.max(1, Math.floor(cpus / 2)),
    queueMb: share(0.03, 64, 256),
    database: {
      shared_buffers: `${databaseMb}MB`,
      effective_cache_size: `${share(0.5, 512, 16_384)}MB`,
      maintenance_work_mem: `${share(0.05, 64, 512)}MB`,
      max_connections: '200',
      max_worker_processes: String(Math.max(8, cpus)),
      max_parallel_workers: String(cpus),
      max_parallel_workers_per_gather: String(Math.min(4, Math.ceil(cpus / 2))),
    },
    photos: {
      NODE_OPTIONS: `--max-old-space-size=${share(0.25, 1024, 4096)}`,
      UV_THREADPOOL_SIZE: String(Math.max(4, cpus)),
    },
  };
};
