<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use Closure;
use OC\Files\Cache\Wrapper\CacheWrapper;
use OCP\Files\Cache\ICache;

/** A list of files without the ones that can't be opened. */
class CheckedCache extends CacheWrapper {
	/** @param Closure(string): bool $isRefused */
	public function __construct(
		ICache $cache,
		private Closure $isRefused,
	) {
		parent::__construct($cache);
	}

	protected function formatCacheEntry($entry) {
		return ($this->isRefused)($entry->getPath()) ? false : $entry;
	}
}