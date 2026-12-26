<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;

/** @template-implements IEventListener<Event> */
class PackListener implements IEventListener {
	public function handle(Event $event): void {
		CheckedStorage::$isPacking = true;
	}
}