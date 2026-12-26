<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCA\Sandook\AppInfo\Application;
use OCP\IAppConfig;

/** The kinds of files people can upload, open and share. Programs are never among them. */
class FileTypes {
	private const GROUPS = [
		'photos' => ['3fr', 'aae', 'ari', 'arw', 'avif', 'bmp', 'cap', 'cin', 'cr2', 'cr3', 'crw', 'dcr', 'dng', 'erf', 'fff', 'gif', 'heic', 'heif', 'hif', 'iiq', 'insp', 'jfif', 'jp2', 'jpe', 'jpeg', 'jpg', 'jxl', 'k25', 'kdc', 'mpo', 'mrw', 'nef', 'nrw', 'orf', 'ori', 'pef', 'png', 'psd', 'raf', 'raw', 'rw2', 'rwl', 'sr2', 'srf', 'srw', 'svg', 'tif', 'tiff', 'webp', 'x3f', 'xmp'],
		'videos' => ['3gp', '3gpp', 'avi', 'flv', 'insv', 'm2t', 'm2ts', 'm4v', 'mkv', 'mov', 'mp4', 'mpe', 'mpeg', 'mpg', 'mts', 'mxf', 'srt', 'ts', 'vob', 'vtt', 'webm', 'wmv'],
		'music' => ['aac', 'aiff', 'amr', 'flac', 'm4a', 'mid', 'midi', 'mka', 'mp3', 'oga', 'ogg', 'opus', 'wav', 'wma'],
		'documents' => ['csv', 'doc', 'docx', 'epub', 'ics', 'key', 'log', 'markdown', 'md', 'mobi', 'numbers', 'odg', 'odp', 'ods', 'odt', 'pages', 'pdf', 'pps', 'ppsx', 'ppt', 'pptx', 'rtf', 'tsv', 'txt', 'vcf', 'whiteboard', 'xls', 'xlsx'],
		'archives' => ['7z', 'gz', 'rar', 'tar', 'tgz', 'zip'],
	];
	private const ON_AT_FIRST = ['photos', 'videos', 'music', 'documents'];
	private const KEY = 'file_types';

	/** @var array<string, true>|null */
	private ?array $allowed = null;

	public function __construct(
		private IAppConfig $config,
	) {
	}

	/** @return array<string, bool> */
	public function getGroups(): array {
		$chosen = $this->config->getValueArray(Application::ID, self::KEY, self::ON_AT_FIRST);
		return array_map(fn (string $group) => in_array($group, $chosen, true), array_combine(array_keys(self::GROUPS), array_keys(self::GROUPS)));
	}

	public function setGroup(string $group, bool $isOn): bool {
		if (!isset(self::GROUPS[$group])) {
			return false;
		}
		$groups = $this->getGroups();
		$groups[$group] = $isOn;
		$this->config->setValueArray(Application::ID, self::KEY, array_keys(array_filter($groups)));
		$this->allowed = null;
		return true;
	}

	/** A name without an ending can't be started by Windows, so it is allowed. */
	public function isAllowed(string $path): bool {
		$name = basename($path);
		// Uploads get a second ending until they are complete.
		$name = preg_replace('/\.ocTransferId\d+\.part$/', '', $name);
		$position = strrpos($name, '.');
		if ($position === false) {
			return true;
		}
		$this->allowed ??= array_fill_keys(array_merge(...array_values(array_intersect_key(self::GROUPS, array_filter($this->getGroups())))), true);
		return isset($this->allowed[strtolower(rtrim(substr($name, $position + 1)))]);
	}
}