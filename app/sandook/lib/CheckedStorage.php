<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OC\Files\Storage\Wrapper\Wrapper;
use OCP\Constants;
use OCP\Files\ForbiddenException;
use OCP\Files\Storage\IStorage;
use Sabre\DAV\Exception\Forbidden;

/** Keeps out files of kinds that are not allowed. Ones that are already in a connected folder can't be opened or shared. */
class CheckedStorage extends Wrapper {
	private FileTypes $types;
	/** Only this part of the storage is what people see, as deleted files and older versions have other names. */
	private string $inside;

	public function __construct(array $parameters) {
		parent::__construct($parameters);
		$this->types = $parameters['types'];
		$this->inside = $parameters['inside'];
	}

	private function isRefused(string $path): bool {
		return str_starts_with($path, $this->inside) && !$this->types->isAllowed($path) && !$this->getWrapperStorage()->is_dir($path);
	}

	private const REFUSAL = 'This kind of file is not allowed here. You can add photos, videos, music and documents.';

	private function check(string $path): void {
		if ($this->isRefused($path)) {
			throw new ForbiddenException(self::REFUSAL, false);
		}
	}

	/** Nextcloud only passes on the reason for a refused move when it comes as this kind of error. */
	private function checkMove(string $path): void {
		if ($this->isRefused($path)) {
			throw class_exists(Forbidden::class) ? new Forbidden(self::REFUSAL) : new ForbiddenException(self::REFUSAL, false);
		}
	}

	public function fopen(string $path, string $mode) {
		if (in_array($mode, ['r', 'rb'], true)) {
			return $this->isRefused($path) ? false : parent::fopen($path, $mode);
		}
		$this->check($path);
		return parent::fopen($path, $mode);
	}

	public function file_get_contents(string $path): string|false {
		return $this->isRefused($path) ? false : parent::file_get_contents($path);
	}

	public function readStream(string $path) {
		return $this->isRefused($path) ? false : parent::readStream($path);
	}

	public function file_put_contents(string $path, mixed $data): int|float|false {
		$this->check($path);
		return parent::file_put_contents($path, $data);
	}

	public function writeStream(string $path, $stream, ?int $size = null): int {
		$this->check($path);
		return parent::writeStream($path, $stream, $size);
	}

	public function touch(string $path, ?int $mtime = null): bool {
		$this->check($path);
		return parent::touch($path, $mtime);
	}

	public function rename(string $source, string $target): bool {
		if (!$this->is_dir($source)) {
			$this->checkMove($target);
		}
		return parent::rename($source, $target);
	}

	public function copy(string $source, string $target): bool {
		if (!$this->is_dir($source)) {
			$this->checkMove($target);
		}
		return parent::copy($source, $target);
	}

	public function copyFromStorage(IStorage $sourceStorage, string $sourceInternalPath, string $targetInternalPath): bool {
		if (!$sourceStorage->is_dir($sourceInternalPath)) {
			$this->checkMove($targetInternalPath);
		}
		return parent::copyFromStorage($sourceStorage, $sourceInternalPath, $targetInternalPath);
	}

	public function moveFromStorage(IStorage $sourceStorage, string $sourceInternalPath, string $targetInternalPath): bool {
		if (!$sourceStorage->is_dir($sourceInternalPath)) {
			$this->checkMove($targetInternalPath);
		}
		return parent::moveFromStorage($sourceStorage, $sourceInternalPath, $targetInternalPath);
	}

	public function isSharable(string $path): bool {
		return !$this->isRefused($path) && parent::isSharable($path);
	}

	public function getPermissions(string $path): int {
		$permissions = parent::getPermissions($path);
		return $this->isRefused($path) ? $permissions & ~Constants::PERMISSION_SHARE : $permissions;
	}
}